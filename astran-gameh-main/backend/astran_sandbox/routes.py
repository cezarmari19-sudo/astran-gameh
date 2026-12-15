"""Endpoint-uri FastAPI pentru sandbox-ul Luau si pentru Code Editor-ul jocului (proiect
real de fisiere: foldere/subfoldere/fisiere, adancime nelimitata).

Se ataseaza din server.py:
    api.include_router(make_sandbox_router(get_current_user, db))
(dependintele sunt primite ca argumente, ca sa nu existe import circular)

============================================================================
MODELUL DE PROIECT (foldere + fisiere, nu o lista plata)
============================================================================
Proiectul unui joc se tine in colectia `game_scripts`:
    { game_id, files: [{path, source}], folders: [path, ...], updated_at }

- `files[].path` e calea COMPLETA, cu extensie, asa cum o vede utilizatorul in File
  Explorer: "scripts/player/movement.lua", "README.md", "assets/notes.txt". Folderele
  nu sunt entitati separate cu ID propriu - sunt DERIVATE din path-urile fisierelor
  (exact ca intr-un repo Git), plus lista explicita `folders` de mai jos.
- `folders` tine path-urile de foldere care exista dar NU au (inca) niciun fisier in
  ele - altfel un folder gol ar disparea din proiect (nu poate fi reprezentat doar din
  path-urile fisierelor). Un folder care are deja un fisier in el nu trebuie listat
  aici separat (arborele complet = folders U dirname(f) pentru fiecare fisier U toti
  stramosii lor), dar nu e o eroare daca apare si acolo si aici.
- Adancimea e nelimitata ca principiu; MAX_PATH_DEPTH de mai jos e doar un plafon de
  SIGURANTA (anti-abuz), nu o limita de design - vezi cerinta "fara limita artificiala".

============================================================================
CE SE EXECUTA CU ADEVARAT: DOAR .lua / .luau
============================================================================
Sandbox-ul (runner.py -> binarul C++ luau-sandbox, vezi host.cpp) intelege NUMAI Luau,
si numele lui de modul (folosite de require() si de fisierul "main" care ruleaza primul)
NU accepta punct - e un contract fixat in binarul compilat, pe care nu il pot schimba
fara o recompilare pe server (build.sh). De-aia:
    - Un fisier de proiect cu path "scripts/player/movement.lua" devine, DOAR pentru
      sandbox, modulul Luau "scripts/player/movement" (extensia se scoate) - vezi
      luau_bundle() mai jos. E exact conventia require() din Lua, care oricum nu
      foloseste extensii.
    - Fisierul de la radacina "main.lua" e "main" pentru sandbox - deci e in
      continuare fisierul care ruleaza primul (ENTRY_NAME din runner.py ramane "main").
    - Orice alt fisier (.md, .py, .ts, .json, orice) e organizare REALA, salvata si
      editabila cu highlighting corespunzator, dar NU ajunge la sandbox - nu exista
      (inca) un motor care sa execute Python/JS/Kotlin/C++/C# aici, si nu pretindem
      ca ar exista. Arhitectura permite adaugarea altor "motoare" per extensie mai
      tarziu, fara sa schimbe modelul de fisiere de mai sus.

Jocurile vechi (game_scripts cu {name, source} fara extensie, sau game["script"] ca
string simplu) se migreaza automat LA CITIRE in noul model (vezi _migrate_legacy_files),
nimic manual necesar; la urmatorul Save se rescriu deja in formatul nou.

============================================================================
PERMISIUNI (Game Collaboration / Tester) - vezi game_permissions.py
============================================================================
Accesul NU mai e doar "owner sau nimic": un Editor poate avea acces total sau restrans
pe anumite foldere/fisiere (allowed_paths/denied_paths), cu permisiuni granulare
(create/edit/delete fisiere, delete foldere). Un Tester NU ajunge niciodata aici - vede
doar Play Mode (server.py), niciodata Code Editor-ul.

Pentru un Editor cu acces restrans, Save NU inlocuieste tot proiectul (ca la owner) -
se schimba DOAR domeniul lui, restul ramane neatins, chiar daca el nu l-a trimis in
payload (altfel ar putea sterge fisiere din afara domeniului lui doar omitandu-le).
"""
from __future__ import annotations

import logging
import re
import time
from collections import defaultdict, deque
from dataclasses import dataclass, field as dc_field
from datetime import datetime, timezone
from typing import Literal, Any, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from . import age_audit as _age_audit
from . import age_guard as _age_guard
from . import content_policy as _content_policy
from .project_rev import ProjectConflict, save_project_doc
from . import versions as _versions
from . import changelog as _changelog
from . import plugins as _plugins
from . import plugin_market as _market
from . import moderation_service as _MS
from . import age_policy as _AP
from .scene_validation import clean_scene
from .scope_rules import target_escalation

from .runner import (
    MAX_NAME_CHARS,
    MAX_SOURCE_CHARS,
    SandboxUnavailable,
    files_from_source,
    run_cached_files,
    run_files,
    validate_files,
)

try:
    from .game_permissions import get_game_access, path_allowed, filter_project_to_scope
except Exception:  # noqa: BLE001 - modulul de permisiuni e optional, ca restul modulelor sandbox
    get_game_access = None
    path_allowed = None
    filter_project_to_scope = None

log = logging.getLogger("astran.sandbox")

RUNS_PER_MINUTE = 30
RATE_LIMIT_WINDOW_SECONDS = 60.0
# Cat de des se curata recent_runs de utilizatori inactivi (vezi check_rate_limit mai
# jos) - nu la fiecare request, ca sa nu coste un scan complet al dictionarului de
# fiecare data cand cineva ruleaza un script.
RATE_LIMIT_SWEEP_INTERVAL_SECONDS = 300.0

# ---------- limitele proiectului (Code Editor / File Explorer) ----------
# Astea sunt limitele intregului proiect (toate tipurile de fisiere la un loc), mult
# mai generoase decat MAX_FILES/MAX_TOTAL_CHARS din runner.py, care raman neschimbate
# si se aplica DOAR subsetului de fisiere .lua/.luau trimis catre sandbox (vezi
# luau_bundle() + validate_files() mai jos, apelat explicit la fiecare Save).
MAX_PROJECT_FILES = 300
MAX_PROJECT_FOLDERS = 300
MAX_PATH_CHARS = 240
MAX_PATH_SEGMENT_CHARS = 64
MAX_PATH_DEPTH = 32  # plafon de siguranta anti-abuz, NU o limita practica de design
MAX_FILE_CHARS = MAX_SOURCE_CHARS  # un fisier de proiect poate fi la fel de mare ca un script Luau
MAX_PROJECT_TOTAL_CHARS = 400000  # tot proiectul la un loc (independent de limita stricta doar-Luau)

_PATH_SEGMENT_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,%d}\Z" % MAX_PATH_SEGMENT_CHARS)

# Extensiile care chiar ajung in sandbox-ul Luau (vezi luau_bundle()). Orice alta
# extensie e continut de proiect pur organizational/editabil, nu executabil.
LUAU_EXTENSIONS = (".lua", ".luau")


@dataclass
class _FallbackAccess:
    """Folosit DOAR daca game_permissions.py nu s-a putut incarca deloc - pastreaza
    exact comportamentul dinainte de Faza 2 (doar owner-ul are acces de editare)."""
    role: str = "none"
    can_view_code: bool = False
    can_create_files: bool = False
    can_edit_files: bool = False
    can_delete_files: bool = False
    can_delete_folders: bool = False
    can_change_settings: bool = False
    can_publish: bool = False
    can_play: bool = False
    allowed_paths: Optional[list] = None
    denied_paths: list = dc_field(default_factory=list)

    @property
    def is_owner(self) -> bool:
        return self.role == "owner"


# ---------- validarea unui path (fisier sau folder) ----------

def _validate_path(path: Any, kind: str) -> str:
    if not isinstance(path, str) or not path:
        raise ValueError(f"Invalid {kind} path")
    if len(path) > MAX_PATH_CHARS:
        raise ValueError(f"Path too long: {path[:60]}...")
    if path.startswith("/") or path.endswith("/") or "//" in path:
        raise ValueError(f"Invalid path: {path}")
    segments = path.split("/")
    if len(segments) > MAX_PATH_DEPTH:
        raise ValueError(f"Path too deep (max {MAX_PATH_DEPTH} levels): {path}")
    for seg in segments:
        if seg in (".", ".."):
            raise ValueError(f"Invalid path segment in: {path}")
        if not _PATH_SEGMENT_RE.match(seg):
            raise ValueError(f"Invalid characters in path segment: {seg!r}")
    return path


def path_depth(path: str) -> int:
    return path.count("/") + 1


def parent_folders(path: str) -> list[str]:
    """Toti stramosii unui path (fara path-ul insusi): "a/b/c.lua" -> ["a", "a/b"]."""
    parts = path.split("/")[:-1]
    out = []
    for i in range(1, len(parts) + 1):
        out.append("/".join(parts[:i]))
    return out


VALID_TARGETS = {"server", "client"}
DEFAULT_TARGET = "server"  # comportamentul dinainte de acest camp: totul rula "pe server" (singurul loc care executa Luau)


def _clean_target(raw: Any) -> str:
    """Normalizeaza target-ul unui fisier: doar 'server'/'client' sunt valide: orice
    altceva (lipsa, None, valoare straina) devine 'server', ca sa nu schimbe tacit
    comportamentul jocurilor vechi (salvate inainte sa existe campul asta)."""
    return raw if raw in VALID_TARGETS else DEFAULT_TARGET


def validate_project(files: list[dict], folders: list[Any]) -> tuple[list[dict], list[str]]:
    """Valideaza intreg arborele de proiect. Ridica ValueError cu un mesaj clar la
    prima problema gasita (path invalid, duplicat, fisier/folder in conflict, etc)."""
    if not isinstance(files, list):
        raise ValueError("files must be a list")
    if not isinstance(folders, list):
        raise ValueError("folders must be a list")
    if len(files) > MAX_PROJECT_FILES:
        raise ValueError(f"Too many files (max {MAX_PROJECT_FILES})")
    if len(folders) > MAX_PROJECT_FOLDERS:
        raise ValueError(f"Too many folders (max {MAX_PROJECT_FOLDERS})")

    clean_files: list[dict] = []
    seen_paths: set[str] = set()
    total = 0
    for f in files:
        if not isinstance(f, dict):
            raise ValueError("Invalid file entry")
        path = _validate_path(f.get("path"), "file")
        source = f.get("source", "")
        if not isinstance(source, str):
            raise ValueError(f"Invalid source for file: {path}")
        if len(source) > MAX_FILE_CHARS:
            raise ValueError(f"File '{path}' is too long (max {MAX_FILE_CHARS} characters)")
        if path in seen_paths:
            raise ValueError(f"Duplicate path: {path}")
        seen_paths.add(path)
        total += len(source)
        clean_files.append({"path": path, "source": source, "target": _clean_target(f.get("target"))})
    if total > MAX_PROJECT_TOTAL_CHARS:
        raise ValueError(f"Project is too large together (max {MAX_PROJECT_TOTAL_CHARS} characters)")

    clean_folders: list[str] = []
    seen_folders: set[str] = set()
    for raw in folders:
        path = _validate_path(raw, "folder")
        if path in seen_folders:
            continue
        seen_folders.add(path)
        clean_folders.append(path)

    # un path nu poate fi in acelasi timp fisier SI folder explicit
    conflict = seen_folders & seen_paths
    if conflict:
        raise ValueError(f"'{sorted(conflict)[0]}' is both a file and a folder")

    # un fisier nu poate "contine" alt fisier (a.lua nu poate fi parinte pentru a.lua/b.lua) -
    # se poate intampla doar daca cineva trimite manual un path malformat catre API.
    all_paths = sorted(seen_paths)
    for i, p in enumerate(all_paths):
        prefix = p + "/"
        for other in all_paths[i + 1:]:
            if other.startswith(prefix):
                raise ValueError(f"'{p}' cannot contain other files")
            if not other.startswith(p[:1]):
                break  # sortat alfabetic: nimic de dupa mai poate incepe cu acelasi prefix

    return clean_files, clean_folders


# ---------- fisiere de proiect <-> module Luau pentru sandbox ----------

def is_luau_path(path: str) -> bool:
    return path.endswith(LUAU_EXTENSIONS)


def luau_name_for(path: str) -> str:
    """Path de proiect -> nume de modul Luau (fara extensie) - vezi nota din docstring-ul
    fisierului despre de ce host.cpp/runner.py nu pot accepta puncte in nume."""
    for ext in LUAU_EXTENSIONS:
        if path.endswith(ext):
            return path[: -len(ext)]
    return path


def luau_bundle(files: list[dict]) -> list[dict]:
    """Din tot proiectul, extrage DOAR fisierele .lua/.luau marcate target="server"
    (sau fara target deloc - jocuri vechi, inainte de acest camp) ca listă {name, source} -
    exact formatul pe care runner.py/validate_files/run_files il asteapta neschimbat.

    Fisierele .lua/.luau marcate explicit target="client" NU ajung niciodata aici: nu
    se compileaza si nu se executa pe server. Ele ruleaza pe dispozitivul jucatorului, in
    sandbox-ul din WebView (vezi luau_client_bundle si frontend/src/sandbox/).
    NOTA: serverul cere un fisier `main` in bundle-ul lui; clientul accepta `main` (marcat
    Client) SAU `client/main`, ca un joc sa poata avea intrare si pe server, si pe client."""
    return [
        {"name": luau_name_for(f["path"]), "source": f["source"]}
        for f in files
        if is_luau_path(f["path"]) and _clean_target(f.get("target")) == "server"
    ]


def luau_client_bundle(files: list[dict]) -> list[dict]:
    """Ca luau_bundle, dar pentru fisierele target="client" - acestea NU se ruleaza pe
    server (vezi docstring-ul de mai sus); clientul le cere separat (vezi endpoint-ul
    /games/{id}/client-bundle) si le ruleaza local, in sandbox-ul din WebView (vezi
    frontend/src/sandbox/). Formatul {name, source} e identic cu cel pentru server, ca
    ScriptSandboxWebView sa foloseasca aceeasi validare (validateFiles in runtime.ts,
    oglinda lui validate_files() din runner.py)."""
    return [
        {"name": luau_name_for(f["path"]), "source": f["source"]}
        for f in files
        if is_luau_path(f["path"]) and _clean_target(f.get("target")) == "client"
    ]


def _migrate_legacy_files(raw: list[dict]) -> list[dict]:
    """Jocuri salvate inainte de File Explorer-ul real: {name, source}, nume fara
    extensie si fara foldere. Devin {path, source} cu extensia .lua adaugata, la
    radacina proiectului - comportament identic cu inainte (toate rulau ca Luau)."""
    out = []
    for f in raw:
        if not isinstance(f, dict):
            continue
        if "path" in f and isinstance(f.get("path"), str):
            out.append({
                "path": f["path"],
                "source": f.get("source", "") if isinstance(f.get("source"), str) else "",
                "target": _clean_target(f.get("target")),
            })
            continue
        name = f.get("name")
        if not isinstance(name, str):
            continue
        last_segment = name.split("/")[-1]
        path = name if "." in last_segment else f"{name}.lua"
        out.append({
            "path": path,
            "source": f.get("source", "") if isinstance(f.get("source"), str) else "",
            "target": _clean_target(f.get("target")),
        })
    return out


# ---------- corpuri de request ----------

class ProjectFileBody(BaseModel):
    path: str = Field(min_length=1, max_length=MAX_PATH_CHARS)
    source: str = Field(default="", max_length=MAX_FILE_CHARS)
    # "server" (implicit): fisierul .lua/.luau se compileaza/executa in sandbox-ul de pe
    # server (vezi luau_bundle) - singurul runtime care exista azi, deci si comportamentul
    # dinainte de acest camp. "client": fisierul e salvat si vizibil in editor, dar EXCLUS
    # explicit din executia de pe server; nu exista inca un runtime pe telefon care sa-l
    # ruleze (vezi nota din CodeStudio.tsx) - nu pretindem ca ar exista.
    target: str = Field(default="server", max_length=16)


class SaveProjectBody(BaseModel):
    files: List[ProjectFileBody] = Field(default_factory=list)
    folders: List[str] = Field(default_factory=list, max_length=MAX_PROJECT_FOLDERS)
    # Revizia pe care clientul a incarcat-o (din GET /files sau din ultimul PUT). Daca difera de cea
    # de pe server => 409 (alt dispozitiv / alt colaborator a salvat intre timp), in loc sa fie
    # suprascrisa tacit munca lui. Lipsa campului = client vechi: comportament neschimbat.
    base_rev: Optional[int] = Field(default=None, ge=0)


MAX_GAME_ASSETS = 100


class RunBody(BaseModel):
    # files: intregul proiect curent din editor (nu doar .lua) - filtram noi partea
    # executabila; source: compatibilitate veche (un singur script = "main").
    files: Optional[List[ProjectFileBody]] = None
    source: Optional[str] = Field(default=None, max_length=MAX_SOURCE_CHARS)
    asset_ids: Optional[List[str]] = None  # id-uri de modele din Shop, pentru testare cu Assets.load in editor
    # Playtest din Studio: scena NESALVATA a editorului, ca scripturile sa vada obiectele din ea (workspace). Se valideaza
    # cu aceeasi clean_scene ca la salvare; nu se scrie nimic in baza de date.
    scene: Optional[dict] = None


class SaveAssetsBody(BaseModel):
    asset_ids: List[str] = Field(default_factory=list, max_length=MAX_GAME_ASSETS)


class PluginBody(BaseModel):
    name: str = Field(max_length=200)
    description: Optional[str] = Field(default=None, max_length=1000)
    permissions: List[str] = Field(default_factory=list, max_length=10)
    source: str = Field(max_length=200_000)            # limita reala (50k) o aplica plugins.validate_plugin


class PluginReviewBody(BaseModel):
    decision: Literal["approve", "reject", "suspend"]
    note: Optional[str] = Field(default=None, max_length=1000)    # reject / suspend: motivarea (min. 10 caractere) ajunge la autor
    category: Optional[str] = Field(default=None, max_length=40)  # categoria DSA a deciziei (implicit "other")


class SaveVersionBody(BaseModel):
    label: Optional[str] = Field(default=None, max_length=_versions.MAX_LABEL)
    kind: Literal["manual", "publish"] = "manual"   # "restore" il pune doar serverul, la restaurare


def make_sandbox_router(get_current_user, db) -> APIRouter:
    router = APIRouter(prefix="/sandbox", tags=["sandbox"])
    recent_runs: dict[str, deque] = defaultdict(deque)
    index_ready = False
    last_sweep = time.monotonic()

    def check_rate_limit(user_id: str) -> None:
        nonlocal last_sweep
        now = time.monotonic()
        hits = recent_runs[user_id]
        while hits and now - hits[0] > RATE_LIMIT_WINDOW_SECONDS:
            hits.popleft()
        if len(hits) >= RUNS_PER_MINUTE:
            raise HTTPException(status_code=429, detail="Too many script runs, try again in a minute")
        hits.append(now)

        # Curatare periodica: fara ea, recent_runs ar creste la nesfarsit cu cate o
        # intrare pentru FIECARE user care a rulat vreodata un script, chiar mult dupa
        # ce fereastra lui de 60s a expirat - un memory leak lent, dar real, pe un
        # server care ruleaza luni/ani. Scanam dictionarul doar rar (nu la fiecare
        # request), ca sa nu coste un scan complet de fiecare data.
        if now - last_sweep > RATE_LIMIT_SWEEP_INTERVAL_SECONDS:
            last_sweep = now
            stale = [uid for uid, h in recent_runs.items() if not h or now - h[-1] > RATE_LIMIT_WINDOW_SECONDS]
            for uid in stale:
                del recent_runs[uid]

    def sandbox_error(exc: Exception) -> HTTPException:
        if isinstance(exc, HTTPException):
            return exc
        if isinstance(exc, SandboxUnavailable):
            return HTTPException(status_code=503, detail=str(exc))
        if isinstance(exc, ValueError):
            return HTTPException(status_code=400, detail=str(exc))
        log.exception("sandbox failure")
        return HTTPException(status_code=500, detail="Sandbox failure")

    async def ensure_index() -> None:
        nonlocal index_ready
        if index_ready:
            return
        try:
            await db.game_scripts.create_index("game_id", unique=True)
            await db.game_assets.create_index("game_id", unique=True)
        except Exception:  # noqa: BLE001
            log.warning("could not create game_scripts/game_assets index", exc_info=True)
        index_ready = True

    async def resolve_assets(user_id: str, asset_ids: list[str], with_parts: bool = False) -> list[dict]:
        """Din id-uri de modele din Shop, intoarce doar cele pe care userul chiar le detine
        (autor, cumparate, sau gratis+publice) — restul se ignora silentios, ca un id vechi
        (sters sau devenit privat intre timp) sa nu strice rularea jocului."""
        if not asset_ids:
            return []
        ids = list(dict.fromkeys(asset_ids))[:MAX_GAME_ASSETS]  # dedupe, pastrand ordinea
        items = await db.shop_items.find({"item_id": {"$in": ids}, "kind": "model"}, {"_id": 0}).to_list(MAX_GAME_ASSETS)
        by_id = {it["item_id"]: it for it in items if it.get("moderation_state") != "removed"}

        purchased_ids: set[str] = set()
        to_check = [i for i in ids if i in by_id and by_id[i]["owner_id"] != user_id and by_id[i]["price"] > 0]
        if to_check:
            purchases = await db.shop_purchases.find(
                {"user_id": user_id, "item_id": {"$in": to_check}, "pending": {"$ne": True}}, {"_id": 0}
            ).to_list(len(to_check))
            purchased_ids = {p["item_id"] for p in purchases}

        resolved = []
        for aid in ids:
            it = by_id.get(aid)
            if it is None:
                continue
            owned = it["owner_id"] == user_id or (it["price"] == 0 and it["is_public"]) or aid in purchased_ids
            if not owned:
                continue
            entry = {"id": aid, "name": it.get("name", ""), "object": it.get("object", {})}
            if with_parts:
                # geometria reala (piesele modelului) - doar la cerere: scriptele Luau primesc ca pana acum
                # numai rezumatul "object", ca sa nu umflam fisierul __assets.
                model = it.get("model")
                parts = model.get("parts") if isinstance(model, dict) else None
                entry["parts"] = parts if isinstance(parts, list) else []
            resolved.append(entry)
        return resolved

    async def get_game(game_id: str) -> dict:
        g = await db.games.find_one({"game_id": game_id}, {"_id": 0})
        # SECURITY: un proiect din Cosul de gunoi nu mai e accesibil (cod, rulare, salvare)
        if not g or g.get("deleted"):
            raise HTTPException(status_code=404, detail="Game not found")
        return g

    async def _age_guard_check(g: dict, current: dict, kind: str, *, authoring: bool = False) -> None:
        """Poarta 18+ (age_guard): backend, la fiecare acces. `authoring=True`: proprietarul isi poate administra
        propriul joc 18+ chiar daca nu e verificat, dar nu il poate juca/rula/descarca."""
        try:
            _age_guard.check_game_access(g, current, authoring=authoring, is_owner=g.get("owner_id") == current.get("user_id"))
        except _age_guard.AdultAccessDenied as e:
            await _age_guard.record_denied(db, current, kind, g.get("game_id"))
            raise HTTPException(status_code=403, detail=e.detail())

    async def get_access(g: dict, current: dict):
        """Punct unic de acces, folosit de toate endpoint-urile de mai jos. Daca modulul
        de permisiuni n-a putut fi incarcat, se pastreaza exact comportamentul dinainte
        de Faza 2 (doar owner-ul editeaza; jocul ramane jucabil daca e public)."""
        if get_game_access is not None:
            return await get_game_access(db, g, current)
        if g["owner_id"] == current["user_id"] or current.get("is_platform_admin"):
            return _FallbackAccess(
                role="owner", can_view_code=True, can_create_files=True, can_edit_files=True,
                can_delete_files=True, can_delete_folders=True, can_change_settings=True,
                can_publish=True, can_play=True,
            )
        return _FallbackAccess(role="none", can_play=bool(g.get("is_public")))

    async def load_project(game_id: str, g: dict) -> tuple[list[dict], list[str]]:
        """Intoarce (files, folders) in formatul nou {path, source} / [path...],
        migrand automat orice format vechi gasit in baza de date (vezi docstring)."""
        doc = await db.game_scripts.find_one({"game_id": game_id}, {"_id": 0})
        if doc is not None and isinstance(doc.get("files"), list):
            files = _migrate_legacy_files(doc["files"])
            folders_raw = doc.get("folders")
            folders = [f for f in folders_raw if isinstance(f, str)] if isinstance(folders_raw, list) else []
            return files, folders
        legacy = g.get("script") or ""
        if isinstance(legacy, str) and legacy.strip():
            return [{"path": "main.lua", "source": legacy}], []
        return [], []

    @router.post("/run")
    async def run_source(body: RunBody, current=Depends(get_current_user)):
        """Testeaza scripturile din editor (proprietarul vede output-ul si erorile).

        Primeste intregul proiect curent (body.files) si ruleaza doar subsetul .lua/.luau
        - restul fisierelor (README, alte limbaje) sunt ignorate, nu produc erori.
        Nu foloseste scena unui joc anume (editorul nu ruleaza inca in contextul
        unui joc salvat), deci workspace nu contine obiecte din Studio aici.
        """
        check_rate_limit(current["user_id"])
        try:
            if body.files is not None:
                project_files = [{"path": f.path, "source": f.source, "target": _clean_target(f.target)} for f in body.files]
                files = luau_bundle(project_files)
            elif body.source is not None:
                files = files_from_source(body.source)
            else:
                files = []
            if not any(f["source"].strip() for f in files):
                validate_files(files)
                return {"ok": True, "output": [], "errors": [], "ops": [], "duration": 0.0, "truncated": False}
            assets = await resolve_assets(current["user_id"], body.asset_ids or [])
            scene = clean_scene(body.scene) if body.scene is not None else None
            return await run_files(files, assets=assets, scene=scene)
        except Exception as exc:  # noqa: BLE001
            raise sandbox_error(exc)

    @router.get("/games/{game_id}/files")
    async def get_files(game_id: str, current=Depends(get_current_user)):
        """Proiectul (sau partea din el la care are acces) pentru un joc: fisiere (cu
        path si continut) si folderele goale explicite. Owner-ul vede tot; un Editor
        restrans vede DOAR domeniul lui (allowed_paths/denied_paths); un Tester nu
        ajunge aici deloc (can_view_code=False)."""
        g = await get_game(game_id)
        access = await get_access(g, current)
        if not access.can_view_code:
            raise HTTPException(status_code=403, detail="No access to this project's code")
        await _age_guard_check(g, current, "game_files", authoring=True)
        files, folders = await load_project(game_id, g)
        if filter_project_to_scope is not None:
            files, folders = filter_project_to_scope(files, folders, access)
        rev_doc = await db.game_scripts.find_one({"game_id": game_id}, {"_id": 0, "rev": 1})
        return {"files": files, "folders": folders, "rev": int((rev_doc or {}).get("rev") or 0)}

    @router.put("/games/{game_id}/files")
    async def save_files(game_id: str, body: SaveProjectBody, current=Depends(get_current_user)):
        """Salveaza proiectul.

        Owner (sau platform admin): comportament NESCHIMBAT - inlocuieste toata
        structura (fisiere + foldere), ca inainte de Faza 2.

        Editor cu acces (eventual restrans pe foldere): se schimba DOAR domeniul lui.
        Restul proiectului ramane EXACT neschimbat, chiar daca el nu l-a trimis deloc
        in payload - altfel un Editor fara DELETE pe /server/ ar putea sterge /server/
        doar omitandu-l din ce trimite. Fiecare schimbare (fisier nou/modificat/sters,
        folder sters) e verificata impotriva permisiunilor lui GRANULARE - orice
        incalcare respinge TOT request-ul (atomic), niciodata o salvare partiala.

        Doua validari distincte, cu scopuri diferite, raman neschimbate:
        1. validate_project: structura arborelui in sine (path-uri valide, fara duplicate,
           fara conflicte fisier/folder, in limitele generale ale proiectului).
        2. validate_files (runner.py, NESCHIMBATA): doar subsetul .lua/.luau, cu EXACT
           regulile pe care sandbox-ul le impune.
        """
        g = await get_game(game_id)
        access = await get_access(g, current)
        if not access.can_view_code:
            raise HTTPException(status_code=403, detail="No access to this project's code")

        submitted_files = [f.dict() for f in body.files]
        submitted_folders = list(body.folders)

        # Community 16+: moderare si pe CODUL proiectului (scripturile se salveaza aici, nu doar in games.script). Sexualizarea
        # minorilor respinge mereu; malware/gambling/porno in cod => revizuire umana (cuvintele pot fi comentarii/nume de variabile).
        try:
            _cp_verdict = await _content_policy.enforce_publication(
                db, current, g.get("age_category") or "under_18",
                {"script": "\n".join(str(f.get("source") or "") for f in submitted_files)}, target_type="game", target_id=game_id)
        except _content_policy.ContentRejected as exc:
            raise HTTPException(status_code=422, detail=exc.detail())
        await _content_policy.open_review_case(db, _cp_verdict, target_type="game", target_id=game_id)

        if access.is_owner:
            try:
                files, folders = validate_project(submitted_files, submitted_folders)
                validate_files(luau_bundle(files))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
        else:
            if path_allowed is None:
                raise HTTPException(status_code=403, detail="No permission to edit this project")

            old_files, old_folders = await load_project(game_id, g)

            for f in submitted_files:
                if not path_allowed(f["path"], access):
                    raise HTTPException(status_code=403, detail=f"No access to path: {f['path']}")
            for fld in submitted_folders:
                if not path_allowed(fld, access):
                    raise HTTPException(status_code=403, detail=f"No access to path: {fld}")

            # Comparam (source, target), nu doar source: `target` decide DOAR unde ruleaza fisierul
            # (server vs client). Inainte, un Editor cu drept doar de "view" putea muta un fisier
            # din client in server (sau invers) fara nicio verificare, pentru ca source ramanea identic.
            old_in_scope = {f["path"]: (f["source"], _clean_target(f.get("target"))) for f in old_files if path_allowed(f["path"], access)}
            new_in_scope = {f["path"]: (f["source"], _clean_target(f.get("target"))) for f in submitted_files}
            old_folders_in_scope = {fo for fo in old_folders if path_allowed(fo, access)}
            new_folders_in_scope = set(submitted_folders)

            added = [p for p in new_in_scope if p not in old_in_scope]
            removed = [p for p in old_in_scope if p not in new_in_scope]
            changed = [p for p in new_in_scope if p in old_in_scope and new_in_scope[p] != old_in_scope[p]]
            added_folders = [fo for fo in new_folders_in_scope if fo not in old_folders_in_scope]
            removed_folders = [fo for fo in old_folders_in_scope if fo not in new_folders_in_scope]

            bad = target_escalation(bool(access.allowed_paths or access.denied_paths),
                                    old_in_scope, new_in_scope, added, changed)
            if bad:
                raise HTTPException(status_code=403,
                                    detail=f"A path-restricted editor cannot create or move server code: {bad}")
            if added and not access.can_create_files:
                raise HTTPException(status_code=403, detail="No permission to create files")
            if changed and not access.can_edit_files:
                raise HTTPException(status_code=403, detail="No permission to edit files")
            if removed and not access.can_delete_files:
                raise HTTPException(status_code=403, detail="No permission to delete files")
            if added_folders and not access.can_create_files:
                raise HTTPException(status_code=403, detail="No permission to create folders")
            if removed_folders and not access.can_delete_folders:
                raise HTTPException(status_code=403, detail="No permission to delete folders")

            # Merge: tot ce e in afara domeniului editorului ramane exact ca inainte.
            merged_files = [f for f in old_files if not path_allowed(f["path"], access)] + submitted_files
            merged_folders = list({*[fo for fo in old_folders if not path_allowed(fo, access)], *submitted_folders})

            try:
                files, folders = validate_project(merged_files, merged_folders)
                validate_files(luau_bundle(files))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))

        await ensure_index()
        try:
            prev_files, _prev_folders = await load_project(game_id, g)   # pentru jurnalul de modificari (doar numere, fara nume de fisiere)
        except Exception:  # noqa: BLE001
            prev_files = None
        try:
            new_rev = await save_project_doc(db, game_id, files, folders, body.base_rev)
        except ProjectConflict:
            raise HTTPException(status_code=409, detail="The project was changed elsewhere. Reload it before saving.")
        if prev_files is not None:
            _msg = _changelog.describe_files(_changelog.files_diff(prev_files, files))
            if _msg:
                await _changelog.record_change(db, game_id, current["user_id"], "files", _msg)
        out_files, out_folders = (files, folders)
        if not access.is_owner and filter_project_to_scope is not None:
            out_files, out_folders = filter_project_to_scope(files, folders, access)
        return {"ok": True, "files": out_files, "folders": out_folders, "rev": new_rev}

    @router.get("/games/{game_id}/assets")
    async def get_game_assets(game_id: str, parts: bool = False, current=Depends(get_current_user)):
        """Id-urile modelelor din Shop atasate unui joc (owner sau Editor cu acces)."""
        g = await get_game(game_id)
        access = await get_access(g, current)
        if not access.can_view_code:
            raise HTTPException(status_code=403, detail="No access to this project")
        await _age_guard_check(g, current, "game_assets", authoring=True)
        await ensure_index()
        doc = await db.game_assets.find_one({"game_id": game_id}, {"_id": 0})
        asset_ids = doc["asset_ids"] if doc and isinstance(doc.get("asset_ids"), list) else []
        resolved = await resolve_assets(g["owner_id"], asset_ids, with_parts=parts)
        # pastram si id-urile care nu s-au putut rezolva (ex: itemul a fost sters), ca sa le poata scoate din lista
        resolved_ids = {a["id"] for a in resolved}
        missing = [aid for aid in asset_ids if aid not in resolved_ids]
        return {"asset_ids": asset_ids, "assets": resolved, "missing_ids": missing}

    @router.put("/games/{game_id}/assets")
    async def save_game_assets(game_id: str, body: SaveAssetsBody, current=Depends(get_current_user)):
        """Salveaza lista de modele din Shop atasate unui joc (inlocuieste lista veche) -
        necesita can_edit_files SAU can_change_settings (owner le are mereu pe amandoua)."""
        g = await get_game(game_id)
        access = await get_access(g, current)
        if not (access.can_edit_files or access.can_change_settings):
            raise HTTPException(status_code=403, detail="No permission to change attached assets")
        asset_ids = list(dict.fromkeys(body.asset_ids))[:MAX_GAME_ASSETS]  # dedupe, pastreaza ordinea
        await ensure_index()
        await db.game_assets.update_one(
            {"game_id": game_id},
            {"$set": {"game_id": game_id, "asset_ids": asset_ids, "updated_at": datetime.now(timezone.utc)}},
            upsert=True,
        )
        return {"ok": True, "asset_ids": asset_ids}

    # ---------------- Plugin-uri proprii ale utilizatorului (vezi plugins.py) ----------------
    # Serverul doar le STOCHEAZA si le valideaza (limite + compilare Luau); executia are loc in sandbox-ul editorului, pe dispozitiv.
    def _clean_plugin_or_400(body: PluginBody) -> dict:
        try:
            clean = _plugins.validate_plugin(body.model_dump() if hasattr(body, "model_dump") else body.dict())
            files, _folders = validate_project([{"path": "main.lua", "source": clean["source"], "target": "server"}], [])
            validate_files(luau_bundle(files))            # aceeasi compilare Luau ca la salvarea fisierelor unui joc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        return clean

    @router.get("/plugins")
    async def list_my_plugins(current=Depends(get_current_user)):
        plugins = await _plugins.list_plugins(db, current["user_id"])
        status = await _market.status_by_plugin(db, current["user_id"])      # statusul ultimei trimiteri la review, per plugin
        return {"plugins": [{**p, "listing": status.get(p["plugin_id"])} for p in plugins], "max_plugins": _plugins.MAX_PLUGINS_PER_USER}

    @router.get("/plugins/{plugin_id}")
    async def get_my_plugin(plugin_id: str, current=Depends(get_current_user)):
        doc = await _plugins.get_plugin(db, current["user_id"], plugin_id)
        if not doc:
            raise HTTPException(status_code=404, detail="Plugin not found")
        return {"plugin": _plugins.full(doc)}

    @router.post("/plugins")
    async def create_my_plugin(body: PluginBody, current=Depends(get_current_user)):
        check_rate_limit(current["user_id"])
        clean = _clean_plugin_or_400(body)
        try:
            doc = await _plugins.create_plugin(db, current["user_id"], clean)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        return {"plugin": _plugins.full(doc)}

    @router.put("/plugins/{plugin_id}")
    async def update_my_plugin(plugin_id: str, body: PluginBody, current=Depends(get_current_user)):
        check_rate_limit(current["user_id"])
        doc = await _plugins.update_plugin(db, current["user_id"], plugin_id, _clean_plugin_or_400(body))
        if not doc:
            raise HTTPException(status_code=404, detail="Plugin not found")
        return {"plugin": _plugins.full(doc)}

    @router.delete("/plugins/{plugin_id}")
    async def delete_my_plugin(plugin_id: str, current=Depends(get_current_user)):
        if not await _plugins.delete_plugin(db, current["user_id"], plugin_id):
            raise HTTPException(status_code=404, detail="Plugin not found")
        return {"ok": True}

    # ---------------- Piata de plugin-uri (faza 2), vezi plugin_market.py ----------------
    # DSA: raportarile / notificarile despre un plugin PUBLICAT, dovezile, deciziile cu motivare, plangerea interna si raportul de
    # transparenta trec prin fluxul DSA EXISTENT (moderation_service, tinta "plugin"). Aici doar APROBAREA e o actiune simpla de
    # personal; respingerea si suspendarea sunt decizii DSA luate prin moderation_service.decide (autorul primeste motivarea si
    # poate face plangere), iar adminii/moderatorii le gestioneaza in consola de moderare existenta.
    def _market_error(exc: Exception):
        if isinstance(exc, LookupError):
            return HTTPException(status_code=404, detail=str(exc.args[0]) if exc.args else "Not found")
        return HTTPException(status_code=400, detail=str(exc))

    def _require_staff(current: dict) -> None:
        if not _MS.role_of(current):               # acelasi RBAC ca moderarea: citit din DB, la fiecare cerere
            raise HTTPException(status_code=403, detail="Moderation staff only")

    @router.post("/plugins/{plugin_id}/submit")
    async def submit_my_plugin(plugin_id: str, current=Depends(get_current_user)):
        """Trimite versiunea curenta la review. NU devine publica pana nu o aproba personalul. Doar grupele 16+ / 18+."""
        check_rate_limit(current["user_id"])
        info = _AP.evaluate_access(current)          # varsta calculata de SERVER, niciodata din client
        age_ok, why = _market.publish_age_check(info.band, info.limited, info.restricted)
        if not age_ok:
            raise HTTPException(status_code=403, detail=why)
        plugin = await _plugins.get_plugin(db, current["user_id"], plugin_id)
        if not plugin:
            raise HTTPException(status_code=404, detail="Plugin not found")
        # aceeasi politica automata de continut ca pentru jocuri (strict: plugin-urile ajung in jocuri ale minorilor)
        try:
            verdict = await _content_policy.enforce_publication(
                db, current, "under_18", {"title": plugin["name"], "description": plugin.get("description", ""), "script": plugin["source"]},
                target_type="plugin", target_id=plugin_id)
        except _content_policy.ContentRejected as exc:
            raise HTTPException(status_code=422, detail=exc.detail())
        author = current.get("display_name") or current.get("username") or "Unknown"
        try:
            doc = await _market.submit_listing(db, plugin, author)
        except ValueError as exc:
            raise _market_error(exc)
        await _content_policy.open_review_case(db, verdict, target_type="plugin", target_id=doc["listing_id"])
        return {"listing": _market.summarize(doc)}

    @router.post("/plugins/{plugin_id}/withdraw")
    async def withdraw_my_plugin(plugin_id: str, current=Depends(get_current_user)):
        n = await _market.withdraw_plugin(db, current["user_id"], plugin_id)
        return {"ok": True, "withdrawn": n}

    @router.get("/market/plugins")
    async def browse_market(query: Optional[str] = None, limit: int = 50, current=Depends(get_current_user)):
        return {"plugins": await _market.list_market(db, query, limit)}

    @router.get("/market/plugins/{listing_id}")
    async def market_plugin_detail(listing_id: str, current=Depends(get_current_user)):
        """Detaliu + COD SURSA (oricine poate citi ce instaleaza). Un plugin nepublicat se vede doar autorului si personalului."""
        doc = await _market.get_listing(db, listing_id)
        privileged = bool(doc) and (doc["owner_id"] == current["user_id"] or bool(_MS.role_of(current)))
        if not doc or (doc["status"] != "approved" and not privileged):
            raise HTTPException(status_code=404, detail="Plugin not available")
        out = _market.detail(doc)
        if not privileged:
            out.pop("review", None)
        return {"plugin": out}

    @router.post("/market/plugins/{listing_id}/install")
    async def install_market_plugin(listing_id: str, current=Depends(get_current_user)):
        check_rate_limit(current["user_id"])
        try:
            plugin = await _market.install_listing(db, current["user_id"], listing_id)
        except (LookupError, ValueError) as exc:
            raise _market_error(exc)
        return {"plugin": _plugins.full(plugin)}

    @router.get("/market/admin/queue")
    async def market_admin_queue(status: str = "pending", current=Depends(get_current_user)):
        _require_staff(current)
        try:
            return {"listings": await _market.admin_queue(db, status)}
        except ValueError as exc:
            raise _market_error(exc)

    @router.post("/market/admin/listings/{listing_id}/review")
    async def market_admin_review(listing_id: str, body: PluginReviewBody, current=Depends(get_current_user)):
        """approve = actiune de personal. reject / suspend = DECIZIE DSA (motivare catre autor + drept de plangere), prin moderation_service."""
        _require_staff(current)
        try:
            if body.decision == "approve":
                doc = await _market.approve_listing(db, listing_id, current["user_id"], body.note)
                return {"listing": _market.summarize(doc)}
            listing = await _market.get_listing(db, listing_id)
            if not listing:
                raise HTTPException(status_code=404, detail="Listing not found")
            if body.decision == "reject" and listing["status"] != "pending":
                raise HTTPException(status_code=400, detail="Only a pending plugin can be rejected")
            if body.decision == "suspend" and listing["status"] != "approved":
                raise HTTPException(status_code=400, detail="Only a published plugin can be suspended")
            category = body.category if body.category in _MS.CATEGORIES else "other"
            case = await _MS.open_own_initiative_case(db, current, target_type="plugin", target_id=listing_id, category=category, summary=body.note or "")
            res = await _MS.decide(db, current, case["report_id"], {
                "action": "remove_content_policy" if body.decision == "reject" else "restrict_content",
                "reasoning": body.note or "", "tos_provision": "Plugin publication rules"})
        except _MS.ModerationError as exc:
            raise HTTPException(status_code=exc.status, detail=exc.message)
        except (LookupError, ValueError) as exc:
            raise _market_error(exc)
        out = await _market.get_listing(db, listing_id)
        return {"listing": _market.summarize(out), "decision_id": res["decision"]["decision_id"]}

    # ---------------- Istoric de versiuni (snapshot-uri scena + proiect, restaurare) ----------------
    # DOAR proprietarul: un snapshot contine tot proiectul, iar un Editor cu domeniu restrans nu are voie sa-l vada integral.
    async def _versions_owner(game_id: str, current: dict) -> dict:
        g = await get_game(game_id)
        access = await get_access(g, current)
        if getattr(access, "role", None) != "owner":
            raise HTTPException(status_code=403, detail="Only the owner can manage the version history")
        await _age_guard_check(g, current, "game_versions", authoring=True)
        return g

    async def _snapshot_current(game_id: str, g: dict, current: dict, *, label, kind: str) -> dict:
        files, folders = await load_project(game_id, g)
        rev_doc = await db.game_scripts.find_one({"game_id": game_id}, {"_id": 0, "rev": 1})
        return await _versions.create_version(
            db, game_id, scene=g.get("scene") or {}, files=files, folders=folders,
            rev=(rev_doc or {}).get("rev") or 0, label=label, kind=kind, user_id=current["user_id"],
        )

    @router.get("/games/{game_id}/versions")
    async def list_game_versions(game_id: str, current=Depends(get_current_user)):
        await _versions_owner(game_id, current)
        return {"versions": await _versions.list_versions(db, game_id), "max_versions": _versions.MAX_VERSIONS}

    @router.post("/games/{game_id}/versions")
    async def create_game_version(game_id: str, body: SaveVersionBody, current=Depends(get_current_user)):
        check_rate_limit(current["user_id"])
        g = await _versions_owner(game_id, current)
        doc = await _snapshot_current(game_id, g, current, label=body.label, kind=body.kind)
        await _changelog.record_change(db, game_id, current["user_id"], "version", f"Saved version \"{doc.get('label', '')}\"")
        return {"version": _versions.summarize(doc)}

    # ---------------- Jurnal de modificari (colaborare asincrona) ----------------
    @router.get("/games/{game_id}/changes")
    async def list_game_changes(game_id: str, limit: int = 50, current=Depends(get_current_user)):
        """Cine a schimbat ce si cand. Vizibil proprietarului si editorilor (nu testerilor); contine doar rezumate, fara continut."""
        g = await get_game(game_id)
        access = await get_access(g, current)
        if getattr(access, "role", None) not in ("owner", "editor"):
            raise HTTPException(status_code=403, detail="Only collaborators can see the activity log")
        rows = await _changelog.list_changes(db, game_id, limit)
        ids = list({r["user_id"] for r in rows})
        users = await db.users.find({"user_id": {"$in": ids}}, {"_id": 0, "user_id": 1, "username": 1, "display_name": 1}).to_list(len(ids) or 1) if ids else []
        names = {u["user_id"]: (u.get("display_name") or u.get("username") or "Unknown") for u in users}
        return {"changes": [{"change_id": r["change_id"], "kind": r["kind"], "summary": r["summary"], "created_at": r["created_at"],
                             "user": names.get(r["user_id"], "Unknown"), "mine": r["user_id"] == current["user_id"]} for r in rows]}

    @router.post("/games/{game_id}/versions/{version_id}/restore")
    async def restore_game_version(game_id: str, version_id: str, current=Depends(get_current_user)):
        """Readuce scena si proiectul la o versiune. Mai intai salveaza starea CURENTA ca snapshot "restore" (anulabil)."""
        check_rate_limit(current["user_id"])
        g = await _versions_owner(game_id, current)
        snap = await _versions.get_version(db, game_id, version_id)
        if not snap:
            raise HTTPException(status_code=404, detail="Version not found")
        try:
            scene = clean_scene(snap.get("scene") or {"objects": [], "sky": "#0F1012", "ground": "#1A1D21"})
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"This version's scene is no longer valid: {exc}")
        await _snapshot_current(game_id, g, current, label=f"Before restore of \"{snap.get('label', 'version')}\"", kind="restore")
        files, folders = snap.get("files") or [], snap.get("folders") or []
        try:
            new_rev = await save_project_doc(db, game_id, files, folders, None)
        except Exception as exc:  # noqa: BLE001
            raise sandbox_error(exc)
        await db.games.update_one({"game_id": game_id}, {"$set": {"scene": scene, "updated_at": datetime.now(timezone.utc)}, "$inc": {"scene_rev": 1}})
        await _changelog.record_change(db, game_id, current["user_id"], "restore", f"Restored version \"{snap.get('label', 'version')}\"")
        return {"ok": True, "rev": new_rev, "scene": scene, "files": files, "folders": folders, "scene_rev": int(g.get("scene_rev") or 0) + 1}

    @router.delete("/games/{game_id}/versions/{version_id}")
    async def delete_game_version(game_id: str, version_id: str, current=Depends(get_current_user)):
        await _versions_owner(game_id, current)
        if not await _versions.delete_version(db, game_id, version_id):
            raise HTTPException(status_code=404, detail="Version not found")
        return {"ok": True}

    @router.post("/games/{game_id}/run")
    async def run_game_script(game_id: str, current=Depends(get_current_user)):
        """Ruleaza partea Luau a proiectului unui joc si intoarce operatiile (create/set/
        destroy/world/material) pe care le va reda ecranul de Play. Obiectele din scena
        Studio a jocului sunt puse la dispozitia scriptului ca piese deja existente in
        workspace (vezi runner.scene_file), ca proprietarul sa poata scrie, de exemplu,
        workspace.Cube1.Material = m1.

        Poate fi apelat de oricine are voie sa INTRE in joc (owner, Editor, Tester, sau
        oricine daca jocul e public) — comportamentul jocului trebuie sa fie acelasi
        pentru toti jucatorii, ca in Play Mode obisnuit. Verificarea reala de acces la
        JOIN se face in server.py (/games/{id}/play); aici e un al doilea strat de
        siguranta (item 15 - nu te bazezi doar pe un singur punct de control).
        """
        check_rate_limit(current["user_id"])
        g = await get_game(game_id)
        access = await get_access(g, current)
        if not access.can_play:
            raise HTTPException(status_code=403, detail="No access to play this game")
        await _age_guard_check(g, current, "game_run")   # inainte de a incarca/rula orice continut
        try:
            project_files, _folders = await load_project(game_id, g)
            files = luau_bundle(project_files)
            if not files:
                return {"ok": True, "output": [], "errors": [], "ops": [], "duration": 0.0, "truncated": False}

            asset_doc = await db.game_assets.find_one({"game_id": game_id}, {"_id": 0})
            asset_ids = asset_doc["asset_ids"] if asset_doc and isinstance(asset_doc.get("asset_ids"), list) else []
            # Assets.load ruleaza in numele proprietarului jocului (nu al jucatorului curent):
            # proprietarul e cel care a atasat modelele jocului, deci accesul se verifica pe el.
            assets = await resolve_assets(g["owner_id"], asset_ids)

            scene = g.get("scene")
            return await run_cached_files(files, assets=assets, scene=scene)
        except Exception as exc:  # noqa: BLE001
            raise sandbox_error(exc)

    @router.get("/games/{game_id}/scene-models")
    async def get_scene_models(game_id: str, current=Depends(get_current_user)):
        """Geometria modelelor din Shop pe care scena jocului le refera (obiecte type="model").
        Foloseste ACELASI resolver ca Assets.load (resolve_assets): se intorc doar modelele pe care
        proprietarul jocului chiar le detine; restul apar in `missing_ids`. Acelasi acces ca Play."""
        check_rate_limit(current["user_id"])
        g = await get_game(game_id)
        access = await get_access(g, current)
        if not access.can_play:
            raise HTTPException(status_code=403, detail="No access to play this game")
        await _age_guard_check(g, current, "scene_models")
        objs = (g.get("scene") or {}).get("objects") or []
        wanted = list(dict.fromkeys(
            o["assetId"] for o in objs
            if isinstance(o, dict) and o.get("type") == "model" and isinstance(o.get("assetId"), str)
        ))[:MAX_GAME_ASSETS]
        resolved = await resolve_assets(g["owner_id"], wanted, with_parts=True)
        got = {a["id"] for a in resolved}
        return {"models": resolved, "missing_ids": [a for a in wanted if a not in got]}

    @router.get("/games/{game_id}/client-bundle")
    async def get_client_bundle(game_id: str, current=Depends(get_current_user)):
        """Fisierele target="client" ale jocului, plus datele de care au nevoie
        (assets, scena), pentru ca APARATUL JUCATORULUI sa le ruleze local (vezi
        frontend/src/sandbox/ScriptSandboxWebView.tsx). Spre deosebire de
        /games/{id}/run (care EXECUTA scriptul pe server), acest endpoint NU ruleaza
        nimic - doar intoarce datele; executia (si deci orice eventual bug/comportament
        gresit al scriptului jocului) ramane complet pe dispozitivul jucatorului, nu
        atinge niciodata serverul sau alti jucatori.

        Acelasi control de acces ca /games/{id}/run: oricine are voie sa INTRE in joc
        (owner, Editor, Tester, sau oricine daca jocul e public)."""
        check_rate_limit(current["user_id"])
        g = await get_game(game_id)
        access = await get_access(g, current)
        if not access.can_play:
            raise HTTPException(status_code=403, detail="No access to play this game")
        await _age_guard_check(g, current, "client_bundle")   # inainte de a incarca orice continut al jocului

        project_files, _folders = await load_project(game_id, g)
        files = luau_client_bundle(project_files)
        if not files:
            return {"files": [], "assets": [], "scene": None}

        asset_doc = await db.game_assets.find_one({"game_id": game_id}, {"_id": 0})
        asset_ids = asset_doc["asset_ids"] if asset_doc and isinstance(asset_doc.get("asset_ids"), list) else []
        # Acelasi principiu ca la /run: Assets.load ruleaza in numele proprietarului
        # jocului, nu al jucatorului curent - proprietarul e cel care a atasat modelele.
        assets = await resolve_assets(g["owner_id"], asset_ids)

        return {"files": files, "assets": assets, "scene": g.get("scene")}

    return router