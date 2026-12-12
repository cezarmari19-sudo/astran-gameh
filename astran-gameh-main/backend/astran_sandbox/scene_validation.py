"""Validarea scenei unui joc (obiectele din Studio) la scriere.

PROBLEMA: `scene` era un dict fara schema si fara limite (server.py: GameCreateBody / GameUpdateBody). Era
trimis tuturor jucatorilor (client-bundle) si randat direct de ecranul Play. Un owner / editor putea salva
un milion de obiecte, culori invalide sau numere uriase si bloca aplicatia fiecarui jucator care intra in joc.
Aici: structura abuziva e RESPINSA (ValueError -> 400), iar valorile gresite sunt CURATATE (implicit /
clamp), ca scenele vechi cu date murdare sa poata fi salvate in continuare. Doar stdlib.
"""
from __future__ import annotations

import math
import re
from typing import Any

MAX_SCENE_OBJECTS = 1000          # acelasi plafon ca runner.scene_file
MAX_COORD = 1_000_000.0
MAX_SCALE = 10_000.0
MAX_SCENE_FOLDERS = 200          # foldere din Explorer (organizare; nu influenteaza Play)
GROUND_MIN, GROUND_MAX = 4.0, 2000.0   # ca GROUND_MIN / GROUND_MAX din frontend/src/studio/sceneShared.ts
DEFAULT_OBJECT_COLOR = "#a3a3a3"
_COLOR = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\Z")
_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,64}\Z")
_TYPE = re.compile(r"^[A-Za-z0-9_-]{1,20}\Z")
_NUM_KEYS = ("x", "y", "z", "rx", "ry", "rz")
_SCALE_KEYS = ("scale", "sx", "sy", "sz")
_BOOL_KEYS = ("visible", "solid", "initial", "enabled", "locked", "anchored")
# Properties: material (aceleasi nume ca in Model Studio; lipsa = aspectul vechi), transparenta 0..1, atribute proprii.
_MATERIALS = ("matte", "glossy", "metal", "glass", "neon")
MAX_ATTRIBUTES = 16
# Terrain (heightmap) si Lighting - aceleasi limite ca frontend/src/studio/terrain.ts si lighting.ts
TERRAIN_MIN_RES, TERRAIN_MAX_RES = 4, 64
TERRAIN_MIN_SIZE, TERRAIN_MAX_SIZE = 16.0, 400.0
TERRAIN_H_MIN, TERRAIN_H_MAX = -20.0, 60.0
TERRAIN_MATERIALS = 5            # grass, sand, rock, snow, dirt
_HEX6 = re.compile(r"^#[0-9a-fA-F]{6}\Z")
# UI Editor (scene.ui) - aceleasi limite ca frontend/src/studio/uiLayout.ts
UI_MAX_ELEMENTS = 200
UI_MAX_TEXT = 200
_UI_TYPES = ("frame", "text", "button", "icon")
_UI_ACTIONS = ("none", "show", "hide", "toggle", "respawn", "leave")
_UI_ICON = re.compile(r"^[a-z0-9]+(-[a-z0-9]+){0,5}\Z")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_ATTR_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,31}\Z")
# Obiect din Shop pus in scena (type == "model"): referinta la item_id-ul REAL (acelasi id ca la
# Assets.load) + dimensiunea naturala a modelului (folosita la coliziune in Play).
MODEL_TYPE = "model"
_EXTENT_KEYS = ("ex", "ey", "ez")


def _num(v: Any, default: float, lo: float, hi: float) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return default
    return max(lo, min(hi, float(v)))


def _color(v: Any, default: str) -> str:
    return v if isinstance(v, str) and _COLOR.match(v) else default


def clean_attributes(raw: Any) -> dict:
    """Atributele unui obiect ({nume: text | numar | bool}), citibile din scripturi cu part:GetAttribute(nume).
    Max 16, nume simplu (litere/cifre/_), text max 128. Orice altceva se ignora (nu se respinge scena)."""
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    for k, v in raw.items():
        if len(out) >= MAX_ATTRIBUTES:
            break
        if not isinstance(k, str) or not _ATTR_KEY.match(k):
            continue
        if isinstance(v, bool):
            out[k] = v
        elif isinstance(v, (int, float)):
            if math.isfinite(v):
                out[k] = float(max(-MAX_COORD, min(MAX_COORD, v)))
        elif isinstance(v, str):
            out[k] = v[:128]
    return out


def _finite(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _clean_terrain(raw: Any) -> dict:
    """Terrain: {res, size, heights[(res+1)^2], paint[(res+1)^2], water?}. Structura gresita => ValueError (nu o ghicim);
    valorile din interior se limiteaza (clamp), ca un client vechi/gresit sa nu poata strica scena."""
    if not isinstance(raw, dict):
        raise ValueError("Scene terrain must be an object")
    res, size = raw.get("res"), raw.get("size")
    if isinstance(res, bool) or not isinstance(res, int) or not TERRAIN_MIN_RES <= res <= TERRAIN_MAX_RES:
        raise ValueError(f"Terrain res must be an integer {TERRAIN_MIN_RES}..{TERRAIN_MAX_RES}")
    if not _finite(size) or not TERRAIN_MIN_SIZE <= size <= TERRAIN_MAX_SIZE:
        raise ValueError(f"Terrain size must be {TERRAIN_MIN_SIZE:g}..{TERRAIN_MAX_SIZE:g}")
    n = (res + 1) * (res + 1)
    heights, paint = raw.get("heights"), raw.get("paint")
    if not isinstance(heights, list) or len(heights) != n:
        raise ValueError("Terrain heights must be a list of (res+1)^2 numbers")
    if paint is None:
        paint = [0] * n
    if not isinstance(paint, list) or len(paint) != n:
        raise ValueError("Terrain paint must be a list of (res+1)^2 integers")
    out = {
        "res": res,
        "size": float(size),
        "heights": [round(min(TERRAIN_H_MAX, max(TERRAIN_H_MIN, float(h))), 2) if _finite(h) else 0.0 for h in heights],
        "paint": [p if isinstance(p, int) and not isinstance(p, bool) and 0 <= p < TERRAIN_MATERIALS else 0 for p in paint],
    }
    if _finite(raw.get("water")):
        out["water"] = round(min(TERRAIN_H_MAX, max(TERRAIN_H_MIN, float(raw["water"]))), 1)
    return out


def _clean_lighting(raw: Any) -> dict:
    """Lighting: valori numerice limitate, culori #rrggbb; orice altceva se ignora."""
    if not isinstance(raw, dict):
        raise ValueError("Scene lighting must be an object")
    out: dict = {}
    for k, lo, hi in (("ambient", 0.0, 2.0), ("sun", 0.0, 3.0), ("sunAzimuth", 0.0, 360.0), ("sunElevation", 5.0, 90.0),
                      ("fogNear", 0.0, 2000.0), ("fogFar", 1.0, 4000.0)):
        if _finite(raw.get(k)):
            out[k] = float(min(hi, max(lo, raw[k])))
    for k in ("ambientColor", "sunColor", "fogColor"):
        if isinstance(raw.get(k), str) and _HEX6.match(raw[k]):
            out[k] = raw[k].lower()
    if raw.get("fog") is True:
        out["fog"] = True
    if "fogNear" in out and "fogFar" in out and out["fogFar"] <= out["fogNear"]:
        out["fogFar"] = out["fogNear"] + 1.0
    return out


def scene_rev_filter(game_id: str, base_rev: Optional[int]) -> dict:
    """Filtrul pentru scrierea scenei ca COMPARE-AND-SET pe scene_rev (colaborare asincrona): scrierea se potriveste doar daca
    scena nu s-a schimbat de la revizia pe care s-a bazat clientul. Jocurile vechi n-au campul => revizia 0. Fara base_rev
    (client vechi) nu se compara nimic."""
    flt: dict = {"game_id": game_id}
    if base_rev is not None:
        flt["$or"] = [{"scene_rev": base_rev}] + ([{"scene_rev": {"$exists": False}}] if base_rev == 0 else [])
    return flt


def _ui_num(v: Any, default: float, lo: float, hi: float) -> float:
    return float(min(hi, max(lo, v))) if _finite(v) else default


def _clean_ui(raw: Any) -> list:
    """Interfata jocului: lista de elemente {id, type, ...}. Structura gresita => ValueError; valorile se limiteaza (clamp),
    elementele invalide se arunca, referintele moarte (parinte / tinta de actiune) se taie - nu pierdem restul interfetei."""
    if not isinstance(raw, list):
        raise ValueError("Scene ui must be a list")
    if len(raw) > UI_MAX_ELEMENTS:
        raise ValueError(f"Too many ui elements (max {UI_MAX_ELEMENTS})")
    els: dict = {}
    for e in raw:
        if not isinstance(e, dict):
            continue
        eid, typ = e.get("id"), e.get("type")
        if not isinstance(eid, str) or not _ID.match(eid) or eid in els or typ not in _UI_TYPES:
            continue
        name = e.get("name")
        c: dict = {
            "id": eid, "type": typ,
            "name": _CONTROL.sub("", name)[:48] if isinstance(name, str) and name.strip() else typ.capitalize(),
            "ax": _ui_num(e.get("ax"), 0.5, 0, 1), "ay": _ui_num(e.get("ay"), 0.5, 0, 1),
            "ox": _ui_num(e.get("ox"), 0, -4000, 4000), "oy": _ui_num(e.get("oy"), 0, -4000, 4000),
            "w": _ui_num(e.get("w"), 100, 0, 4000), "h": _ui_num(e.get("h"), 40, 0, 4000),
            "color": e["color"].lower() if isinstance(e.get("color"), str) and _HEX6.match(e["color"]) else "#1f2937",
            "transparency": _ui_num(e.get("transparency"), 0, 0, 1),
            "radius": _ui_num(e.get("radius"), 8, 0, 200),
            "visible": e.get("visible") is not False,
        }
        if e.get("fill") is True:
            c["fill"] = True
        if isinstance(e.get("text"), str):
            c["text"] = _CONTROL.sub("", e["text"])[:UI_MAX_TEXT]
        if isinstance(e.get("textColor"), str) and _HEX6.match(e["textColor"]):
            c["textColor"] = e["textColor"].lower()
        if _finite(e.get("fontSize")):
            c["fontSize"] = _ui_num(e["fontSize"], 16, 8, 96)
        if isinstance(e.get("icon"), str) and _UI_ICON.match(e["icon"]):
            c["icon"] = e["icon"]
        if isinstance(e.get("parentId"), str):
            c["parentId"] = e["parentId"]
        act = e.get("action")
        if typ == "button" and isinstance(act, dict) and act.get("kind") in _UI_ACTIONS:
            a = {"kind": act["kind"]}
            if act["kind"] in ("show", "hide", "toggle"):
                a["target"] = act.get("target") if isinstance(act.get("target"), str) else ""
            c["action"] = a
        els[eid] = c
    for c in els.values():                       # parinte: doar un frame existent, fara cicluri; altfel elementul urca la ecran
        pid = c.get("parentId")
        if pid is None:
            continue
        seen, cur, ok = {c["id"]}, pid, True
        while cur is not None:
            p = els.get(cur)
            if p is None or p["type"] != "frame" or cur in seen:
                ok = False
                break
            seen.add(cur)
            cur = p.get("parentId")
        if not ok:
            del c["parentId"]
    for c in els.values():                       # tinta unei actiuni trebuie sa existe, altfel actiunea devine "none"
        a = c.get("action")
        if a and "target" in a and (a["target"] not in els or a["target"] == c["id"]):
            c["action"] = {"kind": "none"}
    return list(els.values())


def _clean_folders(raw: Any) -> list:
    """Folderele din Explorer: {id, name, parentId?}. Structura abuziva -> ValueError; valorile gresite se curata.
    Un parentId care nu exista sau care ar crea un ciclu se elimina (folderul devine radacina) - nu pierdem date."""
    if not isinstance(raw, list):
        raise ValueError("Scene folders must be a list")
    if len(raw) > MAX_SCENE_FOLDERS:
        raise ValueError(f"Too many scene folders (max {MAX_SCENE_FOLDERS})")
    folders: dict = {}
    for f in raw:
        if not isinstance(f, dict):
            continue
        fid = f.get("id")
        if not isinstance(fid, str) or not _ID.match(fid) or fid in folders:
            continue
        name = f.get("name")
        folder = {"id": fid, "name": (name[:64] if isinstance(name, str) and name.strip() else "Folder")}
        pid = f.get("parentId")
        if isinstance(pid, str):
            folder["parentId"] = pid
        folders[fid] = folder
    for folder in folders.values():
        pid = folder.get("parentId")
        if pid is None:
            continue
        seen, cur, ok = {folder["id"]}, pid, True
        while cur is not None:
            if cur not in folders or cur in seen:
                ok = False
                break
            seen.add(cur)
            cur = folders[cur].get("parentId")
        if not ok:
            del folder["parentId"]
    return list(folders.values())


def clean_scene(scene: Any) -> dict:
    if not isinstance(scene, dict):
        raise ValueError("Scene must be an object")
    objects = scene.get("objects", [])
    if not isinstance(objects, list):
        raise ValueError("Scene objects must be a list")
    if len(objects) > MAX_SCENE_OBJECTS:
        raise ValueError(f"Too many scene objects (max {MAX_SCENE_OBJECTS})")
    folders = _clean_folders(scene["folders"]) if "folders" in scene else None
    folder_ids = {f["id"] for f in folders} if folders is not None else set()
    out_objects = []
    for o in objects:
        if not isinstance(o, dict):
            continue
        oid, otype = o.get("id"), o.get("type")
        if not isinstance(oid, str) or not _ID.match(oid) or not isinstance(otype, str) or not _TYPE.match(otype):
            continue   # fara id/type valid obiectul nu poate fi nici randat, nici referit
        c: dict = {"id": oid, "type": otype, "color": _color(o.get("color"), DEFAULT_OBJECT_COLOR)}
        if otype == MODEL_TYPE:
            asset_id = o.get("assetId")
            if not isinstance(asset_id, str) or not _ID.match(asset_id):
                continue   # un model fara id real nu poate fi incarcat -> nu pastram un obiect gol / placeholder
            c["assetId"] = asset_id
            for k in _EXTENT_KEYS:
                if k in o:
                    c[k] = _num(o[k], 1.0, 0.0, MAX_SCALE)
        for k in _NUM_KEYS:
            if k in o:
                c[k] = _num(o[k], 0.0, -MAX_COORD, MAX_COORD)
        for k in ("x", "y", "z"):
            c.setdefault(k, 0.0)
        for k in _SCALE_KEYS:
            if k in o:
                c[k] = _num(o[k], 1.0, 0.0, MAX_SCALE)
        c.setdefault("scale", 1.0)
        for k in _BOOL_KEYS:
            if isinstance(o.get(k), bool):
                c[k] = o[k]
        if "transparency" in o:
            c["transparency"] = _num(o["transparency"], 0.0, 0.0, 1.0)
        if isinstance(o.get("material"), str) and o["material"] in _MATERIALS:
            c["material"] = o["material"]
        attrs = clean_attributes(o.get("attributes"))
        if attrs:
            c["attributes"] = attrs
        for k, mx in (("name", 64), ("spawnKind", 20), ("teamId", 64)):
            if isinstance(o.get(k), str):
                c[k] = o[k][:mx]
        if isinstance(o.get("folderId"), str) and o["folderId"] in folder_ids:
            c["folderId"] = o["folderId"]   # folderId catre un folder inexistent se ignora: obiectul ramane in scena
        out_objects.append(c)
    # parentId (ierarhie intre obiecte): pastrat doar daca parintele exista si nu se formeaza un ciclu
    wanted = {o["id"]: o["parentId"] for o in scene.get("objects") or []
              if isinstance(o, dict) and isinstance(o.get("id"), str) and isinstance(o.get("parentId"), str)}
    by_id = {c.get("id"): c for c in out_objects}
    for c in out_objects:
        parent = wanted.get(c.get("id"))
        if parent not in by_id:
            continue
        cur, seen = parent, set()
        while cur is not None and cur != c["id"] and cur not in seen:
            seen.add(cur)
            cur = by_id.get(cur, {}).get("parentId")
        if cur != c["id"]:
            c["parentId"] = parent
    out: dict = {"objects": out_objects,
                 "sky": _color(scene.get("sky"), "#0F1012"),
                 "ground": _color(scene.get("ground"), "#1A1D21")}
    if folders is not None:
        out["folders"] = folders
    if scene.get("terrain") is not None:                      # null / lipsa = fara terrain
        out["terrain"] = _clean_terrain(scene["terrain"])
    if scene.get("ui") is not None:                           # null / lipsa = fara interfata
        out["ui"] = _clean_ui(scene["ui"])
    if scene.get("lighting") is not None:
        lighting = _clean_lighting(scene["lighting"])
        if lighting:
            out["lighting"] = lighting
    for k in ("groundWidth", "groundDepth"):
        if k in scene:
            out[k] = _num(scene[k], 100.0, GROUND_MIN, GROUND_MAX)
    return out