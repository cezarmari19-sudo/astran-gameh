"""Ruleaza scripturi Luau (unul sau mai multe fisiere) in procesul izolat `luau-sandbox`.

Nu depinde de FastAPI, doar de biblioteca standard.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
import re
import shutil
import signal
import time
from collections import OrderedDict
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).parent
PRELUDE = HERE / "prelude.luau"
DEFAULT_BINARY = HERE / "bin" / "luau-sandbox"

ENTRY_NAME = "main"          # fisierul care ruleaza primul
MAX_FILES = 32
MAX_NAME_CHARS = 64
MAX_SOURCE_CHARS = 20000     # per fisier
MAX_TOTAL_CHARS = 100000     # toate fisierele la un loc
MAX_OPS = 5000
MAX_LOG_LINES = 200
MAX_STDOUT_BYTES = 4 * 1024 * 1024
MAX_CONCURRENT_RUNS = 4
MAX_QUEUED_RUNS = 32  # rulari care pot astepta un slot; peste aceasta valoare -> SandboxBusy (503)
_waiting = 0
CACHE_SIZE = 128

SHAPE_TYPES = {"cube", "sphere", "cylinder", "cone", "pyramid"}
OP_KINDS = ("create", "set", "destroy", "world", "material")
_HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}\Z")
_NAME_RE = re.compile(r"^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*\Z")
_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}\Z")       # id de obiect (din script sau din scena Studio)
_MATERIAL_ID_RE = re.compile(r"^m[0-9]{1,4}\Z")         # id de material: m1, m2, ...

import logging

log = logging.getLogger("astran.sandbox.runner")


class SandboxUnavailable(RuntimeError):
    """Binarul luau-sandbox nu este instalat pe server."""


class SandboxBusy(SandboxUnavailable):
    """Prea multe rulari in asteptare: raspundem imediat 503 in loc sa crestem o coada nelimitata."""


# ---------- fisiere ----------

# Numele rezervate pentru fisierele pe care le adauga serverul (nu scriptul jocului).
# Host-ul (host.cpp, validName) accepta doar litere, cifre, _ - si /, deci NU pot incepe cu "@".
ASSETS_FILE_NAME = "__assets"  # citit de prelude.luau pentru Assets.load
SCENE_FILE_NAME = "__scene"    # citit de prelude.luau: obiectele facute in Studio
RESERVED_NAMES = {ASSETS_FILE_NAME, SCENE_FILE_NAME}


def validate_files(files: Any) -> list[dict]:
    """Verifica lista de fisiere {name, source} si intoarce o copie curata. Ridica ValueError."""
    if not isinstance(files, list):
        raise ValueError("files must be a list")
    if len(files) > MAX_FILES:
        raise ValueError(f"Too many scripts (max {MAX_FILES})")

    clean: list[dict] = []
    seen: set[str] = set()
    total = 0
    for f in files:
        if not isinstance(f, dict):
            raise ValueError("Invalid script entry")
        name = f.get("name")
        source = f.get("source", "")
        if not isinstance(name, str) or not isinstance(source, str):
            raise ValueError("Invalid script entry")
        if len(name) > MAX_NAME_CHARS or not _NAME_RE.match(name):
            raise ValueError(f"Invalid script name '{name[:40]}' (use letters, numbers, _ - and /)")
        if name in RESERVED_NAMES:
            raise ValueError(f"The script name '{name}' is reserved")
        if name in seen:
            raise ValueError(f"Duplicate script name '{name}'")
        if len(source) > MAX_SOURCE_CHARS:
            raise ValueError(f"Script '{name}' is too long (max {MAX_SOURCE_CHARS} characters)")
        seen.add(name)
        total += len(source)
        clean.append({"name": name, "source": source})

    if total > MAX_TOTAL_CHARS:
        raise ValueError(f"Scripts are too long together (max {MAX_TOTAL_CHARS} characters)")
    return clean


def files_from_source(source: str) -> list[dict]:
    """Un singur script (compatibilitate) = fisierul 'main'."""
    return [{"name": ENTRY_NAME, "source": source}]


MAX_ASSETS = 200


def assets_file(assets: list[dict]) -> Optional[dict]:
    """Construieste fisierul special "__assets" din modelele cumparate de joc.

    `assets` = [{"id": str, "name": str, "object": {"type", "color", "scale"}}, ...]
    Datele sunt deja curatate de shop_routes.py inainte sa ajunga aici; tot facem
    o verificare minima, ca sa nu trimitem catre Luau ceva neasteptat.
    """
    if not assets:
        return None
    clean = []
    for a in assets[:MAX_ASSETS]:
        if not isinstance(a, dict):
            continue
        aid, name, obj = a.get("id"), a.get("name"), a.get("object")
        if not isinstance(aid, str) or not isinstance(obj, dict):
            continue
        clean.append({"id": aid, "name": name if isinstance(name, str) else "", "object": obj})
    if not clean:
        return None
    # ensure_ascii=False: numele cu diacritice (ă, î, ș...) raman octeti UTF-8 direct in
    # string, nu \uXXXX — decodorul JSON scris de mana in Luau (prelude.luau) nu reconstruieste
    # UTF-8 din \uXXXX, doar il inlocuieste cu "?"; ca octeti bruti insa trec neschimbati.
    payload = json.dumps(clean, ensure_ascii=False)
    return {"name": ASSETS_FILE_NAME, "source": "return " + json.dumps(payload, ensure_ascii=False)}


MAX_SCENE_OBJECTS = 1000
_SCENE_NAME_JUNK = re.compile(r"[^\w\- .]")


_ATTR_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,31}\Z")


def _scene_attributes(raw: Any) -> dict:
    """Aceleasi reguli ca scene_validation.clean_attributes (max 16, nume simplu, text max 128)."""
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    for k, v in raw.items():
        if len(out) >= 16:
            break
        if not isinstance(k, str) or not _ATTR_KEY_RE.match(k):
            continue
        if isinstance(v, bool):
            out[k] = v
        elif isinstance(v, (int, float)) and math.isfinite(v):
            out[k] = float(v)
        elif isinstance(v, str):
            out[k] = v[:128]
    return out


def scene_file(scene: Any) -> Optional[dict]:
    """Construieste fisierul special "__scene" cu obiectele facute in Studio, ca scriptul sa le poata alege.

    Obiectele din Studio nu au (inca) nume, deci primesc unul automat dupa tip si numarul lor de ordine:
    Cube1, Cube2, Sphere1, Cylinder1, Cone1, Tree1... Daca un obiect are un camp "name", se foloseste acela.
    Markerul "spawn" nu se trimite.
    """
    if not isinstance(scene, dict):
        return None
    objects = scene.get("objects")
    if not isinstance(objects, list) or not objects:
        return None

    counters: dict[str, int] = {}
    clean = []
    for o in objects[:MAX_SCENE_OBJECTS]:
        if not isinstance(o, dict):
            continue
        oid, otype = o.get("id"), o.get("type")
        if not isinstance(oid, str) or not _ID_RE.match(oid) or not isinstance(otype, str):
            continue
        if otype == "spawn":
            continue
        counters[otype] = counters.get(otype, 0) + 1

        custom = o.get("name")
        name = _SCENE_NAME_JUNK.sub("", custom).strip()[:64] if isinstance(custom, str) else ""
        if not name:
            name = f"{otype.capitalize()[:20]}{counters[otype]}"

        entry: dict = {"id": oid, "name": name, "type": otype[:20]}
        for key, default in (("x", 0.0), ("y", 0.0), ("z", 0.0), ("scale", 1.0), ("sx", 1.0), ("sy", 1.0), ("sz", 1.0)):
            n = _number(o.get(key))
            entry[key] = n if n is not None else default
        color = o.get("color")
        entry["color"] = color.lower() if isinstance(color, str) and _HEX_COLOR.match(color) else "#a3a3a3"
        entry["solid"] = o.get("solid") is not False
        entry["visible"] = o.get("visible") is not False
        if o.get("anchored") is False:
            entry["anchored"] = False
        attrs = _scene_attributes(o.get("attributes"))
        if attrs:
            entry["attributes"] = attrs
        clean.append(entry)

    if not clean:
        return None
    payload = json.dumps(clean, ensure_ascii=False)
    return {"name": SCENE_FILE_NAME, "source": "return " + json.dumps(payload, ensure_ascii=False)}


def _bundle(files: list[dict], assets: Optional[list[dict]] = None, scene: Any = None) -> bytes:
    all_files = list(files)
    for extra in (assets_file(assets) if assets else None, scene_file(scene)):
        if extra is not None:
            all_files.append(extra)

    parts: list[bytes] = []
    for f in all_files:
        data = f["source"].encode("utf-8")
        parts.append(b"@@FILE " + f["name"].encode("ascii") + b" " + str(len(data)).encode("ascii") + b"\n")
        parts.append(data)
        parts.append(b"\n")
    return b"".join(parts)


def _cache_key(files: list[dict], assets: Optional[list[dict]] = None, scene: Any = None) -> str:
    h = hashlib.sha256()
    for f in files:
        h.update(f["name"].encode("utf-8"))
        h.update(b"\0")
        data = f["source"].encode("utf-8")
        h.update(str(len(data)).encode("ascii"))
        h.update(b"\0")
        h.update(data)
    extra = assets_file(assets) if assets else None
    if extra is not None:
        h.update(b"\0" + ASSETS_FILE_NAME.encode("ascii") + b"\0")
        h.update(extra["source"].encode("utf-8"))
    extra_scene = scene_file(scene)
    if extra_scene is not None:
        h.update(b"\0" + SCENE_FILE_NAME.encode("ascii") + b"\0")
        h.update(extra_scene["source"].encode("utf-8"))
    return h.hexdigest()


# ---------- proces ----------

def find_binary() -> Optional[str]:
    candidates = [os.environ.get("LUAU_SANDBOX_BIN"), str(DEFAULT_BINARY), shutil.which("luau-sandbox")]
    for c in candidates:
        if c and os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return None


def _require_bwrap() -> bool:
    """Daca True (implicit), rularea refuza sa porneasca scriptul cand bwrap lipseste
    sau nu functioneaza in acest mediu, in loc sa continue "mai putin izolat" in
    tacere. Se dezactiveaza explicit cu ASTRAN_SANDBOX_REQUIRE_BWRAP=0 - vezi mesajul
    din run_files() pentru cand are sens sa faci asta."""
    return os.environ.get("ASTRAN_SANDBOX_REQUIRE_BWRAP", "1") != "0"


def _make_preexec(timeout_ms: int, jailed: bool = False):
    """Limite de sistem aplicate procesului copil (doar Linux/macOS).

    jailed=True: procesul pornit e `bwrap`, nu luau-sandbox direct. bwrap trebuie sa faca
    clone()/fork() (namespace PID nou + proces init + copilul). Cu RLIMIT_NPROC=0 aceste apeluri
    esueaza cu EAGAIN pentru orice user non-root (adica exact cum ruleaza un container
    hardenizat), deci jail-ul nu pornea niciodata. In acest caz, interdictia de fork o dau
    namespace-ul PID propriu + user namespace-ul imbricat blocat (--disable-userns) din jail."""

    def _apply() -> None:
        try:
            import resource
        except ImportError:
            return
        cpu = max(1, timeout_ms // 1000 + 2)
        gib = 1024 * 1024 * 1024
        limits = [
            (resource.RLIMIT_CPU, (cpu, cpu)),
            (resource.RLIMIT_CORE, (0, 0)),
            (resource.RLIMIT_FSIZE, (0, 0)),
            (resource.RLIMIT_NOFILE, (64, 64)),
            (resource.RLIMIT_AS, (gib, gib)),
            # Aparare in adancime: luau-sandbox e un singur proces, fara thread-uri si
            # fara nevoie sa porneasca vreun alt proces. Daca un bug de memorie in
            # interpretor ar reusi vreodata sa ajunga la fork()/exec(), asta il
            # blocheaza la nivel de kernel, nu doar la nivelul limbajului Luau.
        ]
        if not jailed:
            limits.append((resource.RLIMIT_NPROC, (0, 0)))
        for which, value in limits:
            try:
                resource.setrlimit(which, value)
            except (ValueError, OSError):
                pass

    return _apply


def _kill(proc: asyncio.subprocess.Process) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, AttributeError, OSError):
        try:
            proc.kill()
        except ProcessLookupError:
            pass


# ---------- jail OS suplimentar (bubblewrap) ----------
#
# Strat de izolare IN PLUS fata de rlimit + env gol. Luau insusi nu ofera scriptului nicio
# cale spre OS (fara io/os.execute/require real - vezi host.cpp); stratul de aici acopera
# cazul unui bug de corupere de memorie in interpretorul Luau: codul nativ rezultat s-ar
# trezi intr-un proces fara retea, fara PID-uri/IPC/mount-uri ale gazdei, intr-un filesystem
# READ-ONLY care contine doar binarul, preludiul si (daca binarul e dinamic) bibliotecile lui,
# ca utilizatorul neprivilegiat 65534, fara capabilitati - nu in filesystem-ul real al
# serverului (unde sunt .env, codul sursa etc).
#
# Politica ramane FAIL-CLOSED: fara un jail functional, scriptul NU ruleaza (SandboxUnavailable).
#
# Probe-ul de disponibilitate ruleaza EXACT aceeasi comanda de jail ca rularea reala, cu
# binarul real `luau-sandbox` si un script real. Versiunea veche proba `bwrap ... /bin/true`
# cu doar /bin legat: /bin/true e dinamic si nu isi gasea libc in jail, deci proba esua
# CHIAR si pe masini unde bwrap functiona perfect. Iar jail-ul real lega doar binarul, deci
# un luau-sandbox dinamic (cum il produce build.sh fara -static) nu putea porni nici el.

_BWRAP_RETRY_SECONDS = 30.0   # dupa un esec, reincercam probe-ul la cel mult 30s (nu "pentru totdeauna")
_PROBE_TIMEOUT_SECONDS = 10.0
_PROBE_SOURCE = 'print("astran-jail-ok")'

_probe_lock: Optional[asyncio.Lock] = None
_bwrap_path: Optional[str] = None     # setat doar dupa un probe REUSIT (si ramane valabil)
_probe_failed_at: float = 0.0
_probe_failure: str = ""              # motivul tehnic al ultimului esec (NU se arata utilizatorilor)

_LDD_LINE = re.compile(r"^\s*(?:\S+\s+=>\s+)?(/\S+)")


def _is_static_elf(path: str) -> bool:
    """True daca ELF-ul nu are PT_INTERP (adica nu cere un loader dinamic)."""
    try:
        with open(path, "rb") as f:
            hdr = f.read(64)
            if hdr[:4] != b"\x7fELF" or hdr[4] != 2:  # doar ELF64
                return False
            little = hdr[5] == 1
            order = "little" if little else "big"
            phoff = int.from_bytes(hdr[32:40], order)
            phentsize = int.from_bytes(hdr[54:56], order)
            phnum = int.from_bytes(hdr[56:58], order)
            f.seek(phoff)
            for _ in range(phnum):
                ent = f.read(phentsize)
                if int.from_bytes(ent[0:4], order) == 3:  # PT_INTERP
                    return False
            return True
    except OSError:
        return False


@lru_cache(maxsize=8)
def _shared_libs_cached(binary: str) -> tuple[str, ...]:
    return tuple(_shared_libs_uncached(binary))


def _shared_libs(binary: str) -> list[str]:
    return list(_shared_libs_cached(binary))


def _shared_libs_uncached(binary: str) -> list[str]:
    """Caile bibliotecilor (si ale loader-ului) de care are nevoie un binar DINAMIC, prin `ldd`.
    Se ruleaza doar pe binarul nostru, construit de noi - nu pe cod al creatorilor."""
    ldd = shutil.which("ldd")
    if ldd is None:
        raise SandboxUnavailable("luau-sandbox is dynamically linked and `ldd` is missing (rebuild it static)")
    import subprocess
    out = subprocess.run([ldd, binary], capture_output=True, text=True, timeout=10, env={})
    libs: list[str] = []
    for line in out.stdout.splitlines():
        if "linux-vdso" in line:
            continue
        m = _LDD_LINE.match(line)
        if m and os.path.isfile(m.group(1)):
            real = os.path.realpath(m.group(1))
            for cand in (m.group(1), real):
                if cand not in libs:
                    libs.append(cand)
    return libs


def _jail_args(bwrap: str, binary: str, prelude: Path, cmd: list[str]) -> list[str]:
    """Comanda bwrap completa. Folosita IDENTIC de probe si de rularea reala.

    Fara `--proc /proc` si fara `--dev /dev`: luau-sandbox citeste doar stdin si fisierul
    prelude (vezi host.cpp), deci nu are nevoie de ele. Montarea unui procfs proaspat e cauza
    clasica de esec a bwrap in containere (Docker/K8s maschează /proc), iar lipsa lor
    micsoreaza si suprafata expusa scriptului.
    """
    binary_abs = os.path.abspath(binary)
    prelude_abs = str(prelude.resolve())
    args = [bwrap, "--unshare-all", "--unshare-user"]  # --unshare-user explicit: --uid/--disable-userns il cer
    args += ["--die-with-parent", "--new-session", "--clearenv", "--cap-drop", "ALL",
             "--disable-userns", "--uid", "65534", "--gid", "65534"]
    mounted: set[str] = set()
    paths = [binary_abs, prelude_abs]
    if not _is_static_elf(binary_abs):
        paths += _shared_libs(binary_abs)
    for p in paths:
        if p not in mounted:
            mounted.add(p)
            args += ["--ro-bind", p, p]
    args += ["--tmpfs", "/tmp", "--chdir", "/", "--", *cmd]
    return args


async def _probe_jail(bwrap: str, binary: str) -> Optional[str]:
    """Ruleaza un script banal prin jail-ul real. Intoarce None la succes, altfel motivul."""
    try:
        cmd = _jail_args(bwrap, binary, PRELUDE, [
            binary, "--timeout", "2000", "--mem", "32", "--prelude", str(PRELUDE),
            "--entry", ENTRY_NAME, "--caps", "", "-",
        ])
    except SandboxUnavailable as exc:
        return str(exc)
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, env={}, start_new_session=True,
        )
        out, err = await asyncio.wait_for(
            proc.communicate(_bundle(files_from_source(_PROBE_SOURCE))), timeout=_PROBE_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        return "probe timed out"
    except OSError as exc:
        return f"cannot execute bwrap: {exc}"
    result = parse_output(out, proc.returncode)
    if proc.returncode != 0 or not result["ok"] or not any("astran-jail-ok" in l["msg"] for l in result["output"]):
        detail = (err or b"").decode("utf-8", "replace").strip()[:500]
        return detail or f"jail ran but the test script failed (exit {proc.returncode}, errors={result['errors']})"
    return None


async def _check_bwrap() -> Optional[str]:
    """Calea catre un `bwrap` care a rulat CU SUCCES jail-ul real, sau None.

    Succesul se memoreaza pentru viata procesului. Esecul NU: se reincearca dupa
    _BWRAP_RETRY_SECONDS (un timeout trecator la pornire nu mai blocheaza serverul pana la restart).
    """
    global _probe_lock, _bwrap_path, _probe_failed_at, _probe_failure
    if _bwrap_path is not None:
        return _bwrap_path
    if _probe_lock is None:
        _probe_lock = asyncio.Lock()
    async with _probe_lock:
        if _bwrap_path is not None:
            return _bwrap_path
        if _probe_failure and time.monotonic() - _probe_failed_at < _BWRAP_RETRY_SECONDS:
            return None

        binary = find_binary()
        bwrap = shutil.which("bwrap")
        if binary is None:
            reason = "luau-sandbox binary not found"
        elif bwrap is None:
            reason = "bwrap is not installed (apt-get install bubblewrap)"
        else:
            reason = await _probe_jail(bwrap, binary) or ""

        if reason:
            _probe_failure, _probe_failed_at = reason, time.monotonic()
            log.error(
                "OS-level sandbox (bubblewrap) is NOT usable: %s -- scripts will be refused until it works. "
                "Run `python -m astran_sandbox.diagnose` on this host for a step-by-step diagnosis.", reason)
            return None
        _bwrap_path, _probe_failure = bwrap, ""
        log.info("bubblewrap OK: Luau scripts run in a no-network, read-only, namespaced jail.")
        return bwrap


def sandbox_status() -> dict:
    """Stare curenta (pentru diagnoza/loguri). Nu contine secrete."""
    return {"jail_ok": _bwrap_path is not None, "last_failure": _probe_failure or None,
            "require_bwrap": _require_bwrap()}


def _bwrap_wrap(bwrap: str, binary: str, prelude: Path, cmd: list[str]) -> list[str]:
    return _jail_args(bwrap, binary, prelude, cmd)


# ---------- rezultat ----------

def _number(v: Any) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    if not math.isfinite(v):
        return None
    return float(v)


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


# Plasa tehnica anti-overflow, NU limita de gameplay (gravitatie, viteze, scala etc. le decide
# creatorul). Identica cu SAFE_NUM din frontend/src/sandbox/runtime.ts.
SAFE_NUM = 1e9


def _safe(v: float) -> float:
    return _clamp(v, -SAFE_NUM, SAFE_NUM)


def _bool(v: Any) -> Optional[bool]:
    return v if isinstance(v, bool) else None


def sanitize_ops(raw: Any) -> list[dict]:
    """Rezultatul vine dintr-un script necunoscut: valideaza tot inainte sa ajunga la clienti."""
    if not isinstance(raw, list):
        return []
    clean: list[dict] = []
    for op in raw[:MAX_OPS]:
        if not isinstance(op, dict):
            continue
        kind = op.get("op")
        op_id = op.get("id")
        if kind not in OP_KINDS:
            continue
        if not isinstance(op_id, str) or not _ID_RE.match(op_id):
            continue
        t = _number(op.get("t"))
        item: dict = {"op": kind, "id": op_id, "t": _clamp(t if t is not None else 0.0, 0.0, 60.0)}

        if kind == "world":
            gravity = _number(op.get("gravity"))
            if gravity is not None:
                item["gravity"] = _safe(gravity)
            air = _number(op.get("air"))
            if air is not None:
                item["air"] = _safe(air)
            jump_speed = _number(op.get("jump_speed"))
            if jump_speed is not None:
                item["jump_speed"] = _safe(jump_speed)
            move_speed = _number(op.get("move_speed"))
            if move_speed is not None:
                item["move_speed"] = _safe(move_speed)
            clean.append(item)
            continue

        if kind == "material":
            if not _MATERIAL_ID_RE.match(op_id):
                continue
            name = op.get("name")
            if isinstance(name, str):
                item["name"] = name[:64]
            density = _number(op.get("density"))
            if density is not None:
                item["density"] = _safe(density)
            friction = _number(op.get("friction"))
            if friction is not None:
                item["friction"] = _safe(friction)
            bounce = _number(op.get("bounce"))
            if bounce is not None:
                item["bounce"] = _safe(bounce)
            liquid = _bool(op.get("liquid"))
            if liquid is not None:
                item["liquid"] = liquid
            color = op.get("color")
            if isinstance(color, str) and _HEX_COLOR.match(color):
                item["color"] = color.lower()
            clean.append(item)
            continue

        for axis in ("x", "y", "z"):
            n = _number(op.get(axis))
            if n is not None:
                item[axis] = _safe(n)
        scale = _number(op.get("scale"))
        if scale is not None:
            item["scale"] = _safe(scale)
        shape = op.get("type")
        if isinstance(shape, str) and shape in SHAPE_TYPES:
            item["type"] = shape
        color = op.get("color")
        if isinstance(color, str) and _HEX_COLOR.match(color):
            item["color"] = color.lower()
        name = op.get("name")
        if isinstance(name, str):
            item["name"] = name[:64]
        material = op.get("material")
        if isinstance(material, str) and (material == "" or _MATERIAL_ID_RE.match(material)):
            item["material"] = material
        for key in ("anchored", "collide"):
            b = _bool(op.get(key))
            if b is not None:
                item[key] = b
        for axis in ("vx", "vy", "vz"):
            n = _number(op.get(axis))
            if n is not None:
                item[axis] = _safe(n)
        clean.append(item)
    clean.sort(key=lambda o: o["t"])  # sortare stabila: ordinea pastrata la timp egal
    return clean


def _empty_result(ok: bool = True, errors: Optional[list[str]] = None, truncated: bool = False) -> dict:
    return {
        "ok": ok,
        "output": [],
        "errors": errors or [],
        "ops": [],
        "duration": 0.0,
        "truncated": truncated,
    }


def parse_output(stdout: bytes, returncode: Optional[int]) -> dict:
    result = _empty_result()
    saw_ops = False

    # split("\n") si NU splitlines(): splitlines() rupe linia si la U+2028/U+2029/U+0085/\x0b/\x0c,
    # caractere pe care jsonString din prelude nu le escapeaza. Un nume cu un astfel de caracter
    # spargea linia JSON "ops" in doua jumatati invalide, iar operatiile dispareau fara eroare.
    for line in stdout.decode("utf-8", "replace").split("\n"):
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if not isinstance(msg, dict):
            continue

        kind = msg.get("type")
        if kind in ("print", "warn"):
            if len(result["output"]) < MAX_LOG_LINES:
                result["output"].append({"level": kind, "msg": str(msg.get("msg", ""))[:2000]})
        elif kind == "error":
            if len(result["errors"]) < 20:
                result["errors"].append(str(msg.get("msg", ""))[:2000])
        elif kind == "ops" and not saw_ops:
            saw_ops = True
            data = msg.get("data")
            if isinstance(data, dict):
                result["ops"] = sanitize_ops(data.get("ops"))
                duration = _number(data.get("duration"))
                result["duration"] = _clamp(duration if duration is not None else 0.0, 0.0, 60.0)
                result["truncated"] = bool(data.get("truncated"))

    if returncode not in (0, None) and not result["errors"]:
        result["errors"].append(f"Sandbox stopped unexpectedly (code {returncode})")

    result["ok"] = not result["errors"]
    return result


# ---------- rulare ----------

_semaphore: Optional[asyncio.Semaphore] = None


def _get_semaphore() -> asyncio.Semaphore:
    global _semaphore
    if _semaphore is None:
        _semaphore = asyncio.Semaphore(MAX_CONCURRENT_RUNS)
    return _semaphore


async def run_files(
    files: Any,
    timeout_ms: int = 2000,
    mem_mb: int = 64,
    assets: Optional[list[dict]] = None,
    scene: Any = None,
) -> dict:
    clean = validate_files(files)
    if not any(f["name"] == ENTRY_NAME for f in clean):
        raise ValueError(f"Missing the '{ENTRY_NAME}' script (it runs first)")

    binary = find_binary()
    if binary is None or not PRELUDE.is_file():
        raise SandboxUnavailable("luau-sandbox is not built on this server (run astran_sandbox/build.sh)")

    # Capabilities: decise AICI, server-side, din date deja validate (assets != None
    # inseamna ca shop_routes.py a confirmat ca jocul chiar a cumparat acele modele) -
    # niciodata din continutul scriptului. "core" e mereu acordat de host.cpp insusi;
    # orice capacitate noua se adauga aici, pe nume, nu printr-o lista neagra.
    caps: list[str] = []
    if assets:
        caps.append("assets")
    base_cmd = [
        binary,
        "--timeout", str(timeout_ms),
        "--mem", str(mem_mb),
        "--prelude", str(PRELUDE),
        "--entry", ENTRY_NAME,
        "--caps", ",".join(caps),
        "-",
    ]
    bwrap = await _check_bwrap()
    if bwrap is None and _require_bwrap():
        # Fail-closed: fara jail-ul de OS NU rulam scriptul. Motivul tehnic e in log (si in
        # `python -m astran_sandbox.diagnose`); utilizatorului ii dam un mesaj fara detalii de server.
        raise SandboxUnavailable(
            "Script execution is temporarily unavailable: the server's OS-level sandbox "
            "(bubblewrap) is not working, and scripts are never run without it. "
            "Please contact the server administrator."
        )
    cmd = _bwrap_wrap(bwrap, binary, PRELUDE, base_cmd) if bwrap else base_cmd

    global _waiting
    sem = _get_semaphore()
    if sem.locked() and _waiting >= MAX_QUEUED_RUNS:
        raise SandboxBusy("The script server is busy right now, please try again in a few seconds.")
    _waiting += 1
    try:
        await sem.acquire()
    finally:
        _waiting -= 1
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env={},  # procesul copil nu vede secretele serverului (MONGO_URL, JWT_SECRET...)
            start_new_session=True,
            preexec_fn=_make_preexec(timeout_ms, jailed=bwrap is not None),
        )
        try:
            stdout, _stderr = await asyncio.wait_for(
                proc.communicate(_bundle(clean, assets, scene)),
                timeout=timeout_ms / 1000 + 1.5,
            )
        except asyncio.TimeoutError:
            _kill(proc)
            await proc.wait()
            return _empty_result(ok=False, errors=["Script timed out"], truncated=True)
        except BaseException:
            # anulare (clientul a inchis conexiunea) sau orice alta eroare: fara kill, procesul
            # ramanea in viata pana la propriul timeout si ocupa un slot din cele MAX_CONCURRENT_RUNS.
            _kill(proc)
            raise
    finally:
        sem.release()

    if len(stdout) > MAX_STDOUT_BYTES:
        return _empty_result(ok=False, errors=["Script output too large"])

    return parse_output(stdout, proc.returncode)


async def run_script(source: str, timeout_ms: int = 2000, mem_mb: int = 64) -> dict:
    """Compatibilitate: un singur script = fisierul 'main'."""
    return await run_files(files_from_source(source), timeout_ms, mem_mb)


_cache: "OrderedDict[str, dict]" = OrderedDict()


async def run_cached_files(files: Any, assets: Optional[list[dict]] = None, scene: Any = None) -> dict:
    """Ca run_files, dar retine rezultatele recente (jocurile se ruleaza des, scriptul se schimba rar)."""
    clean = validate_files(files)
    key = _cache_key(clean, assets, scene)
    hit = _cache.get(key)
    if hit is not None:
        _cache.move_to_end(key)
        return hit

    result = await run_files(clean, assets=assets, scene=scene)
    if result["ok"]:
        _cache[key] = result
        while len(_cache) > CACHE_SIZE:
            _cache.popitem(last=False)
    return result