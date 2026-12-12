"""Istoric de versiuni al unui joc: snapshot-uri ale SCENEI + PROIECTULUI (fisiere/foldere), cu restaurare.

Snapshot-ul se face pe server, din ce e SALVAT acum (nu din ce trimite clientul), deci un client nu poate injecta o "versiune"
falsa. Doar proprietarul le poate crea, lista, sterge sau restaura (un Editor cu acces restrans nu are voie sa vada tot proiectul).
Restaurarea creeaza intai un snapshot "restore" al starii curente, deci orice restaurare poate fi anulata.

Autosave NU scrie versiuni: pe platforma "salvat" inseamna "live" pentru un joc public, deci autosave-ul ramane local
(vezi frontend/src/studio/projectDraft.ts). Versiunile se creeaza la cerere ("manual") si la publicare ("publish").
"""
from __future__ import annotations

import re
import secrets
from datetime import datetime, timezone
from typing import Any, Optional

MAX_VERSIONS = 30            # ultimele 30 de versiuni pe joc; cele mai vechi se sterg automat
MAX_LABEL = 80
KINDS = ("manual", "publish", "restore")
_VERSION_ID = re.compile(r"^ver_[0-9a-f]{12}\Z")
_index_ready = False


def valid_version_id(v: Any) -> bool:
    return isinstance(v, str) and bool(_VERSION_ID.match(v))


def clean_label(raw: Any, default: str) -> str:
    if isinstance(raw, str):
        s = " ".join(raw.split())[:MAX_LABEL]
        if s:
            return s
    return default


def build_version_doc(game_id: str, *, scene: Any, files: Any, folders: Any, rev: Any, label: Any, kind: str,
                      user_id: str, now: Optional[datetime] = None) -> dict:
    if kind not in KINDS:
        raise ValueError("Invalid version kind")
    scene = scene if isinstance(scene, dict) else {}
    files = files if isinstance(files, list) else []
    folders = folders if isinstance(folders, list) else []
    objects = scene.get("objects")
    default_label = {"manual": "Saved version", "publish": "Published", "restore": "Before restore"}[kind]
    return {
        "version_id": "ver_" + secrets.token_hex(6),
        "game_id": game_id,
        "kind": kind,
        "label": clean_label(label, default_label),
        "scene": scene,
        "files": files,
        "folders": folders,
        "rev": int(rev) if isinstance(rev, (int, float)) and not isinstance(rev, bool) else 0,
        "created_by": user_id,
        "created_at": now or datetime.now(timezone.utc),
        "object_count": len(objects) if isinstance(objects, list) else 0,
        "file_count": len(files),
        "has_terrain": isinstance(scene.get("terrain"), dict),
    }


def summarize(doc: dict) -> dict:
    """Ce vede clientul in lista (fara scena / continutul fisierelor)."""
    return {k: doc.get(k) for k in ("version_id", "kind", "label", "rev", "created_at", "object_count", "file_count", "has_terrain")}


async def ensure_index(db) -> None:
    global _index_ready
    if _index_ready:
        return
    try:
        await db.game_versions.create_index("version_id", unique=True)
        await db.game_versions.create_index([("game_id", 1), ("created_at", -1)])
    except Exception:  # noqa: BLE001 - indexul e doar optimizare
        pass
    _index_ready = True


async def create_version(db, game_id: str, **kw) -> dict:
    """Insereaza snapshot-ul si taie istoricul la MAX_VERSIONS (cele mai vechi se sterg)."""
    doc = build_version_doc(game_id, **kw)
    await ensure_index(db)
    await db.game_versions.insert_one(dict(doc))
    old = await db.game_versions.find({"game_id": game_id}, {"_id": 0, "version_id": 1}).sort("created_at", -1).skip(MAX_VERSIONS).to_list(1000)
    if old:
        await db.game_versions.delete_many({"game_id": game_id, "version_id": {"$in": [o["version_id"] for o in old]}})
    return doc


async def list_versions(db, game_id: str) -> list:
    await ensure_index(db)
    cur = db.game_versions.find({"game_id": game_id}, {"_id": 0, "scene": 0, "files": 0, "folders": 0}).sort("created_at", -1)
    return [summarize(d) for d in await cur.to_list(MAX_VERSIONS)]


async def get_version(db, game_id: str, version_id: str) -> Optional[dict]:
    if not valid_version_id(version_id):
        return None
    return await db.game_versions.find_one({"game_id": game_id, "version_id": version_id}, {"_id": 0})


async def delete_version(db, game_id: str, version_id: str) -> bool:
    if not valid_version_id(version_id):
        return False
    res = await db.game_versions.delete_one({"game_id": game_id, "version_id": version_id})
    return bool(getattr(res, "deleted_count", 0))
