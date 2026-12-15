"""Avatar Editor: corpul si sloturile echipate ale utilizatorului (persistent, ca in Roblox).

Se ataseaza din server.py:
    api.include_router(make_avatar_router(get_current_user, db))

Colectia Mongo `user_avatars`:
    {user_id, body: {height, width, proportions, head_size, skin_color, body_shape},
     equipped: {slot: item_id | None, ...}, updated_at}

Hainele/accesoriile echipabile vin din Clothes Shop (clothes_routes.py, colectia
`clothes_items`). Fiecare item are un `render_kind`:
- "geometry" (hat, hair, accessory, back, face, effect): continutul e `model.parts`,
  randat ca in Studio, atasat pe corp la un punct de ancorare.
- "texture" (shirt, pants): continutul e `texture_url`, o imagine UV aplicata pe
  geometria corpului (vezi frontend/src/avatar/uvTemplate.ts).

Un item se poate echipa intr-un slot doar daca utilizatorul il detine (proprietar,
gratis+public, sau cumparat din Clothes Shop) SI are continut publicat.

Sloturile sunt extensibile: SLOTS de mai jos e singura lista care trebuie extinsa
cand se adauga o categorie noua. Trebuie sa ramana identica cu SLOTS din
clothes_routes.py.
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

log = logging.getLogger("astran.avatar")

SLOTS: dict[str, str] = {
    "hair": "Păr",
    "shirt": "Tricou",
    "pants": "Pantaloni",
    "shoes": "Încălțăminte",
    "hat": "Pălărie",
    "accessory": "Accesoriu",
    "face": "Față",
    "back": "Accesoriu spate",
    "effect": "Efect",
}

BODY_SHAPES = ("standard", "slim", "broad")


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _clamp(v: float, lo: float, hi: float, default: float) -> float:
    if not isinstance(v, (int, float)) or isinstance(v, bool):
        return default
    v = float(v)
    if v != v or v in (float("inf"), float("-inf")):
        return default
    return round(max(lo, min(hi, v)), 4)


def default_body() -> dict:
    return {
        "height": 1.0,
        "width": 1.0,
        "proportions": 1.0,
        "head_size": 1.0,
        "skin_color": "#E8B48C",
        "body_shape": "standard",
    }


LOOK_KEYS = ("head_shape", "shirt", "pants", "jacket", "shoes", "hair", "hat", "glasses", "face_acc",
             "back", "neck", "eyes", "mouth", "brows")
LOOK_COLORS = ("shirt_color", "pants_color", "jacket_color", "shoes_color", "hair_color", "hat_color")


def clean_look(raw) -> dict:
    """Doar chei cunoscute; id-urile au format strict (catalogul e în frontend), culorile sunt hex."""
    if not isinstance(raw, dict):
        return {}
    out = {}
    for keys, pattern in ((LOOK_KEYS, r"[a-z0-9_]{1,24}"), (LOOK_COLORS, r"#[0-9a-fA-F]{6}")):
        for k in keys:
            v = raw.get(k)
            if isinstance(v, str) and re.fullmatch(pattern, v):
                out[k] = v.lower()
    return out


def clean_body(raw: Optional[dict]) -> dict:
    raw = raw or {}
    d = default_body()
    color = raw.get("skin_color")
    hexre = re.compile(r"^#[0-9a-fA-F]{6}\Z")
    out = {
        "height": _clamp(raw.get("height"), 0.7, 1.4, d["height"]),
        "width": _clamp(raw.get("width"), 0.7, 1.4, d["width"]),
        "proportions": _clamp(raw.get("proportions"), 0.7, 1.3, d["proportions"]),
        "head_size": _clamp(raw.get("head_size"), 0.7, 1.4, d["head_size"]),
        "skin_color": color.lower() if isinstance(color, str) and hexre.match(color) else d["skin_color"],
        "body_shape": raw.get("body_shape") if raw.get("body_shape") in BODY_SHAPES else d["body_shape"],
    }
    look = clean_look(raw.get("look"))
    if look:
        out["look"] = look
    return out


def default_avatar(user_id: str) -> dict:
    return {
        "user_id": user_id,
        "body": default_body(),
        "equipped": {slot: None for slot in SLOTS},
        "updated_at": now_utc(),
    }


class SaveAvatarBody(BaseModel):
    body: dict = Field(default_factory=dict)
    equipped: dict[str, Optional[str]] = Field(default_factory=dict)


async def public_appearance(db, user_id: str) -> dict:
    """Aspectul vizibil celorlalti: corp + itemele ECHIPATE (si inca detinute), citite din DB."""
    doc = await db.user_avatars.find_one({"user_id": user_id}, {"_id": 0}) or {}
    ids = [v for v in (doc.get("equipped") or {}).values() if v]
    items = []
    if ids:
        bought = await db.clothes_purchases.find({"user_id": user_id, "item_id": {"$in": ids}, "pending": {"$ne": True}}).to_list(len(ids))
        owned = {p["item_id"] for p in bought}
        for d in await db.clothes_items.find({"item_id": {"$in": ids}}, {"_id": 0}).to_list(len(ids)):
            if d.get("moderation_state") == "removed":
                continue
            free = d.get("price") == 0 and d.get("is_public")
            parts = (d.get("model") or {}).get("parts")
            if not (free or d.get("owner_id") == user_id or d["item_id"] in owned):
                continue
            if d.get("render_kind") == "texture":
                if d.get("texture_url"):  # imaginea se descarca separat, o data per client
                    items.append({"item_id": d["item_id"], "slot": d.get("slot"), "texture": True})
            elif isinstance(parts, list):
                items.append({"item_id": d["item_id"], "slot": d.get("slot"), "parts": parts})
    return {"body": clean_body(doc.get("body")), "items": items}


def make_avatar_router(get_current_user, db, on_change=None) -> APIRouter:
    router = APIRouter(prefix="/avatar", tags=["avatar"])
    indexes_ready = False

    async def ensure_indexes() -> None:
        nonlocal indexes_ready
        if indexes_ready:
            return
        try:
            await db.user_avatars.create_index("user_id", unique=True)
        except Exception:  # noqa: BLE001
            log.warning("could not create avatar indexes", exc_info=True)
        indexes_ready = True

    async def owned_clothes_items(user_id: str) -> list[dict]:
        """Toate hainele/accesoriile PUBLICATE pe care userul le poate echipa: proprii + cumparate + gratis-publice."""
        purchases = await db.clothes_purchases.find({"user_id": user_id, "pending": {"$ne": True}}, {"_id": 0, "item_id": 1}).to_list(1000)
        purchased_ids = [p["item_id"] for p in purchases]
        cursor = db.clothes_items.find(
            {
                "$and": [
                    {"$or": [{"model": {"$exists": True}}, {"texture_url": {"$exists": True}}]},  # doar cu continut
                    {"$or": [
                        {"owner_id": user_id},
                        {"item_id": {"$in": purchased_ids}},
                        {"price": 0, "is_public": True},
                    ]},
                ]
            },
            {"_id": 0},
        )
        return [d for d in await cursor.to_list(1000) if d.get("moderation_state") != "removed"]

    def _inventory_item(doc: dict) -> dict:
        return {
            "item_id": doc["item_id"],
            "name": doc["name"],
            "slot": doc.get("slot"),
            "render_kind": doc.get("render_kind", "geometry"),
            "thumbnail_url": doc.get("thumbnail_url"),
            "preview": dict(doc.get("object") or {}, part_count=doc.get("part_count")) if doc.get("render_kind") != "texture" else {"has_texture": True},
            "owner_username": doc["owner_username"],
        }

    @router.get("/slots")
    async def list_slots():
        return {"slots": [{"key": k, "label": v} for k, v in SLOTS.items()]}

    @router.get("/inventory")
    async def get_inventory(current=Depends(get_current_user)):
        docs = await owned_clothes_items(current["user_id"])
        return {"items": [_inventory_item(d) for d in docs]}

    @router.get("/texture/{item_id}")
    async def get_texture(item_id: str, current=Depends(get_current_user)):
        """Textura unei haine: detinuta de cel care cere sau purtata de cineva."""
        doc = await db.clothes_items.find_one({"item_id": item_id, "render_kind": "texture"}, {"_id": 0})
        if doc and doc.get("texture_url") and doc.get("moderation_state") != "removed":
            worn = await db.user_avatars.find_one({"$or": [{"equipped.shirt": item_id}, {"equipped.pants": item_id}]})
            if worn or any(d["item_id"] == item_id for d in await owned_clothes_items(current["user_id"])):
                return {"texture_url": doc["texture_url"]}
        raise HTTPException(status_code=404, detail="Texture not found")

    @router.get("/me")
    async def get_my_avatar(current=Depends(get_current_user)):
        await ensure_indexes()
        doc = await db.user_avatars.find_one({"user_id": current["user_id"]}, {"_id": 0})
        if not doc:
            doc = default_avatar(current["user_id"])
            await db.user_avatars.insert_one(doc)
        return {"avatar": doc}

    @router.get("/user/{user_id}")
    async def get_user_avatar(user_id: str, current=Depends(get_current_user)):
        """Avatarul echipat al oricarui utilizator - de folosit in jocuri si profiluri."""
        doc = await db.user_avatars.find_one({"user_id": user_id}, {"_id": 0})
        if not doc:
            doc = default_avatar(user_id)
        equipped = doc.get("equipped") or {}
        item_ids = [v for v in equipped.values() if v]
        content_by_item: dict[str, dict] = {}
        if item_ids:
            docs = await db.clothes_items.find({"item_id": {"$in": item_ids}}, {"_id": 0}).to_list(len(item_ids))
            for d in docs:
                if d.get("moderation_state") == "removed":
                    continue
                if d.get("render_kind") == "texture" and d.get("texture_url"):
                    content_by_item[d["item_id"]] = {"item_id": d["item_id"], "name": d["name"], "render_kind": "texture", "texture_url": d["texture_url"]}
                else:
                    model = d.get("model") or {}
                    if isinstance(model.get("parts"), list):
                        content_by_item[d["item_id"]] = {"item_id": d["item_id"], "name": d["name"], "render_kind": "geometry", "parts": model["parts"]}
        return {"avatar": doc, "equipped_content": content_by_item}

    @router.put("/me")
    async def save_my_avatar(body: SaveAvatarBody, current=Depends(get_current_user)):
        await ensure_indexes()
        clean = clean_body(body.body)

        owned = await owned_clothes_items(current["user_id"])
        owned_by_id = {d["item_id"]: d for d in owned}

        equipped_in: dict = body.equipped or {}
        equipped_out: dict[str, Optional[str]] = {slot: None for slot in SLOTS}
        for slot, item_id in equipped_in.items():
            if slot not in SLOTS:
                continue
            if not item_id:
                equipped_out[slot] = None
                continue
            item = owned_by_id.get(item_id)
            if not item:
                raise HTTPException(status_code=403, detail=f"You don't own item {item_id}")
            if item.get("slot") != slot:
                raise HTTPException(status_code=400, detail=f"Item {item_id} is not a '{slot}' item")
            equipped_out[slot] = item_id

        updates = {"body": clean, "equipped": equipped_out, "updated_at": now_utc()}
        await db.user_avatars.update_one(
            {"user_id": current["user_id"]},
            {"$set": updates, "$setOnInsert": {"user_id": current["user_id"]}},
            upsert=True,
        )
        doc = await db.user_avatars.find_one({"user_id": current["user_id"]}, {"_id": 0})
        if on_change is not None:
            try:
                await on_change(current["user_id"], await public_appearance(db, current["user_id"]))
            except Exception:  # noqa: BLE001 - avatarul e deja salvat; ceilalti il primesc la reconectare
                log.warning("appearance push failed", exc_info=True)
        return {"avatar": doc}

    @router.get("/appearance")
    async def my_appearance(current=Depends(get_current_user)):
        return await public_appearance(db, current["user_id"])

    return router