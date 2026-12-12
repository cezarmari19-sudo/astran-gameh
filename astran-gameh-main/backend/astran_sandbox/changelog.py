"""Evidenta modificarilor unui joc (colaborare asincrona): cine a schimbat ce, cand.

Se inregistreaza DOAR rezumate (numar de obiecte adaugate / sterse / modificate, numar de fisiere, ce setari s-au schimbat),
niciodata continutul si niciodata numele fisierelor: un Editor cu acces restrans pe foldere nu are voie sa afle ce exista in
afara domeniului lui, iar jurnalul e vizibil tuturor colaboratorilor. O salvare fara nicio diferenta nu produce intrare.
Inregistrarea NU poate bloca niciodata o salvare: erorile sunt inghitite (si logate).
"""
from __future__ import annotations

import json
import logging
import secrets
from datetime import datetime, timezone
from typing import Any, Optional

log = logging.getLogger("astran.changelog")
MAX_CHANGES = 200            # ultimele 200 de intrari pe joc
KINDS = ("scene", "files", "settings", "publish", "restore", "version")
_SCENE_FLAGS = ("terrain", "lighting", "ui", "folders")


def _canon(v: Any) -> str:
    return json.dumps(v, sort_keys=True, separators=(",", ":"), default=str)


def scene_diff(old: Any, new: Any) -> dict:
    old, new = (old if isinstance(old, dict) else {}), (new if isinstance(new, dict) else {})

    def objs(s: dict) -> dict:
        return {o["id"]: o for o in (s.get("objects") or []) if isinstance(o, dict) and isinstance(o.get("id"), str)}

    a, b = objs(old), objs(new)
    changed = [k for k in _SCENE_FLAGS if _canon(old.get(k)) != _canon(new.get(k))]
    if any(_canon(old.get(k)) != _canon(new.get(k)) for k in ("sky", "ground", "groundWidth", "groundDepth")):
        changed.append("ground/sky")
    return {
        "added": len(b.keys() - a.keys()),
        "removed": len(a.keys() - b.keys()),
        "modified": sum(1 for k in a.keys() & b.keys() if _canon(a[k]) != _canon(b[k])),
        "changed": changed,
    }


def files_diff(old_files: Any, new_files: Any) -> dict:
    def idx(fs: Any) -> dict:
        return {f["path"]: (f.get("source"), f.get("target")) for f in (fs or []) if isinstance(f, dict) and isinstance(f.get("path"), str)}

    a, b = idx(old_files), idx(new_files)
    return {"added": len(b.keys() - a.keys()), "deleted": len(a.keys() - b.keys()),
            "modified": sum(1 for k in a.keys() & b.keys() if a[k] != b[k])}


def describe_scene(d: dict) -> Optional[str]:
    bits = []
    if d.get("added"): bits.append(f"+{d['added']} objects")
    if d.get("removed"): bits.append(f"-{d['removed']} objects")
    if d.get("modified"): bits.append(f"{d['modified']} objects modified")
    bits += [f"{c} changed" for c in d.get("changed", [])]
    return "Scene: " + ", ".join(bits) if bits else None


def describe_files(d: dict) -> Optional[str]:
    bits = []
    if d.get("added"): bits.append(f"{d['added']} added")
    if d.get("modified"): bits.append(f"{d['modified']} modified")
    if d.get("deleted"): bits.append(f"{d['deleted']} deleted")
    return "Files: " + ", ".join(bits) if bits else None


async def record_change(db, game_id: str, user_id: str, kind: str, summary: str, now: Optional[datetime] = None) -> None:
    """Never raises."""
    try:
        if kind not in KINDS or not summary:
            return
        await db.game_changes.insert_one({
            "change_id": "chg_" + secrets.token_hex(6), "game_id": game_id, "user_id": user_id,
            "kind": kind, "summary": str(summary)[:200], "created_at": now or datetime.now(timezone.utc),
        })
        old = await db.game_changes.find({"game_id": game_id}, {"_id": 0, "change_id": 1}).sort("created_at", -1).skip(MAX_CHANGES).to_list(1000)
        if old:
            await db.game_changes.delete_many({"game_id": game_id, "change_id": {"$in": [o["change_id"] for o in old]}})
    except Exception:  # noqa: BLE001 - jurnalul nu are voie sa strice o salvare
        log.warning("record_change failed", exc_info=True)


async def list_changes(db, game_id: str, limit: int = 50) -> list:
    limit = max(1, min(int(limit), 100))
    cur = db.game_changes.find({"game_id": game_id}, {"_id": 0}).sort("created_at", -1)
    return await cur.to_list(limit)
