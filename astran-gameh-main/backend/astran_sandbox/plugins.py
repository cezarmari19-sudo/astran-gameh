"""Plugin-uri pentru Studio (faza 1: plugin-urile PROPRII ale unui utilizator).

Un plugin = un script Luau + un manifest cu PERMISIUNI declarate (scene.create / scene.modify / scene.delete). Ruleaza in sandbox-ul
existent al editorului (fara retea, fara acces la backend sau la datele altor utilizatori); editorul traduce operatiile lui in
editari de scena doar daca permisiunea exista (vezi frontend/src/studio/pluginOps.ts). Serverul doar STOCHEAZA plugin-urile si le
valideaza (limite + compilare Luau in routes.py); NU executa nimic.

Faza 2 (publicare si instalare de plugin-uri facute de altii, cu aprobare de admin) extinde acelasi document cu `status`.
"""
from __future__ import annotations

import re
import secrets
from datetime import datetime, timezone
from typing import Any, Optional

MAX_PLUGINS_PER_USER = 30
MAX_SOURCE_CHARS = 50_000
MAX_NAME = 48
MAX_DESC = 200
PERMISSIONS = ("scene.create", "scene.modify", "scene.delete")
_PLUGIN_ID = re.compile(r"^plg_[0-9a-f]{12}\Z")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")      # fara caractere de control (\n si \t raman permise in sursa)


def valid_plugin_id(v: Any) -> bool:
    return isinstance(v, str) and bool(_PLUGIN_ID.match(v))


def validate_plugin(raw: Any) -> dict:
    """Curata si valideaza un plugin primit de la client. Structura gresita => ValueError."""
    if not isinstance(raw, dict):
        raise ValueError("Plugin must be an object")
    name = raw.get("name")
    if not isinstance(name, str) or not _CONTROL.sub("", name).strip():
        raise ValueError("Plugin name is required")
    desc = raw.get("description")
    perms = raw.get("permissions", [])
    if not isinstance(perms, list):
        raise ValueError("Plugin permissions must be a list")
    unknown = [p for p in perms if p not in PERMISSIONS]
    if unknown:
        raise ValueError(f"Unknown permission: {str(unknown[0])[:30]}")
    source = raw.get("source")
    if not isinstance(source, str) or not source.strip():
        raise ValueError("Plugin source is required")
    if len(source) > MAX_SOURCE_CHARS:
        raise ValueError(f"Plugin source is too long (max {MAX_SOURCE_CHARS} characters)")
    return {
        "name": _CONTROL.sub("", name).strip()[:MAX_NAME],
        "description": _CONTROL.sub("", desc).strip()[:MAX_DESC] if isinstance(desc, str) else "",
        "permissions": list(dict.fromkeys(perms)),
        "source": _CONTROL.sub("", source),
    }


def summarize(doc: dict) -> dict:
    return {k: doc.get(k) for k in ("plugin_id", "name", "description", "permissions", "version", "status", "updated_at", "origin", "moderation_disabled")}


def full(doc: dict) -> dict:
    # un plugin dezactivat de moderare (copie a unui plugin eliminat) NU mai ofera codul; clientul refuza sa-l ruleze
    return {**summarize(doc), "source": "" if doc.get("moderation_disabled") else doc.get("source", "")}


async def list_plugins(db, owner_id: str) -> list:
    cur = db.user_plugins.find({"owner_id": owner_id}, {"_id": 0, "source": 0}).sort("updated_at", -1)
    return [summarize(d) for d in await cur.to_list(MAX_PLUGINS_PER_USER)]


async def get_plugin(db, owner_id: str, plugin_id: str) -> Optional[dict]:
    if not valid_plugin_id(plugin_id):
        return None
    return await db.user_plugins.find_one({"owner_id": owner_id, "plugin_id": plugin_id}, {"_id": 0})


async def create_plugin(db, owner_id: str, clean: dict, now: Optional[datetime] = None, extra: Optional[dict] = None) -> dict:
    if await db.user_plugins.count_documents({"owner_id": owner_id}) >= MAX_PLUGINS_PER_USER:
        raise ValueError(f"Plugin limit reached (max {MAX_PLUGINS_PER_USER})")
    t = now or datetime.now(timezone.utc)
    doc = {"plugin_id": "plg_" + secrets.token_hex(6), "owner_id": owner_id, **clean, "version": 1, "status": "private",
           "created_at": t, "updated_at": t}
    if extra:
        doc.update(extra)                    # ex. origin = {listing_id, plugin_id, version, author} pentru un plugin instalat
    await db.user_plugins.insert_one(dict(doc))
    return doc


async def update_plugin(db, owner_id: str, plugin_id: str, clean: dict, now: Optional[datetime] = None) -> Optional[dict]:
    cur = await get_plugin(db, owner_id, plugin_id)
    if not cur:
        return None
    new = {**clean, "version": int(cur.get("version") or 1) + 1, "updated_at": now or datetime.now(timezone.utc)}
    await db.user_plugins.update_one({"owner_id": owner_id, "plugin_id": plugin_id}, {"$set": new})
    return {**cur, **new}


async def delete_plugin(db, owner_id: str, plugin_id: str) -> bool:
    if not valid_plugin_id(plugin_id):
        return False
    res = await db.user_plugins.delete_one({"owner_id": owner_id, "plugin_id": plugin_id})
    return bool(getattr(res, "deleted_count", 0))
