# backend/astran_sandbox/clothes_routes.py
"""Clothes Shop: magazin separat, exclusiv pentru haine si accesorii de Avatar Editor.

Complet independent de Shop-ul de obiecte (shop_routes.py) SI de Game Studio
(studio_routes.py / colectia studio_models): colectie proprie (`clothes_items`),
rute proprii (/clothes/...), propriile cumparaturi (`clothes_purchases`).

Geometria itemelor de avatar (hat, hair, accessory, back, face, effect) NU vine din
Game Studio. Vine din Avatar Item Studio - un editor separat in frontend
(frontend/app/avatar-item-studio/[category].tsx) care trimite piesele direct la
PATCH /clothes/items/{id}/geometry, ca body `{parts: [...]}` - acelasi format de
date (dict-uri de piese, validate cu studio_routes.validate_parts) ca in Game Studio,
dar niciodata citit din colectia studio_models.

Doua feluri de item, dupa `render_kind`:
- "geometry": hat, hair, accessory, back, face, effect - piese (dict-uri) trimise
   direct de Avatar Item Studio.
- "texture": shirt, pants - o singura imagine UV (585x559) trimisa de TextureEditor.

Un item e creat ca DRAFT (is_public=False, fara continut) prin POST /clothes/items,
apoi capata continut prin PATCH .../geometry sau PATCH .../texture (dupa render_kind),
si devine vizibil in Shop abia dupa POST .../publish.

Se ataseaza din server.py:
    api.include_router(make_clothes_router(get_current_user, db))

Colectia Mongo `clothes_items`:
    {item_id, owner_id, owner_username, name, description, price, is_public,
     slot (una din SLOTS), render_kind ("geometry"|"texture"), thumbnail_url, downloads,
     -- geometry --
     model: {parts: [...]}, part_count, object: {...} (preview),
     -- texture --
     texture_url: str,
     created_at, updated_at}

Colectia Mongo `clothes_purchases`: {user_id, item_id} unic.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from . import consumer as CONS
from . import merchants as MER
from . import money
from .studio_routes import shape_count, summary_object, validate_parts, MAX_PARTS as STUDIO_MAX_PARTS

log = logging.getLogger("astran.clothes")

PLATFORM_FEE_PERCENT = 5
MAX_NAME_CHARS = 48
MAX_DESC_CHARS = 500
MAX_PRICE = 100000
MAX_THUMB_CHARS = 300000
MAX_TEXTURE_CHARS = 2_500_000  # ~1.8MB binar dupa decodare base64: suficient pentru 585x559 PNG
# Un item de avatar e o singura haina/accesoriu, nu o harta intreaga - limita e mai mica
# decat cea din Game Studio (STUDIO_MAX_PARTS), dar validate_parts o accepta ca parametru comun.
MAX_PARTS_PER_ITEM = 200

# Categoriile din Avatar Editor. Extensibil: adauga o linie aici SI in avatar_routes.SLOTS
# SI in SLOT_DEFS din avatarTypes.ts (frontend) - toate trei identice ca chei.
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

# Care sloturi folosesc textura UV (shirt/pants, din TextureEditor) vs geometrie
# (tot restul, din Avatar Item Studio).
TEXTURE_SLOTS = {"shirt", "pants"}


def render_kind_for_slot(slot: str) -> str:
    return "texture" if slot in TEXTURE_SLOTS else "geometry"


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def new_id(prefix: str) -> str:
    return f"{prefix}{uuid.uuid4().hex[:16]}"


def split_price(price: int) -> tuple[int, int]:
    """(comision, venit_autor). Rotunjire IN SUS, ca in shop_routes: cu `//` taxa era 0 sub 20 de Astrans."""
    if price <= 1:
        return 0, max(price, 0)
    fee = min(-(-price * PLATFORM_FEE_PERCENT // 100), price - 1)
    return fee, price - fee


def _clean_thumbnail(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    if len(value) > MAX_THUMB_CHARS:
        raise HTTPException(status_code=400, detail="Thumbnail is too large")
    if not value.startswith("data:image/") or ";base64," not in value[:64]:
        raise HTTPException(status_code=400, detail="Thumbnail must be an image")
    return value


def _clean_texture(value: str) -> str:
    if not value:
        raise HTTPException(status_code=400, detail="Texture is empty")
    if len(value) > MAX_TEXTURE_CHARS:
        raise HTTPException(status_code=400, detail="Texture is too large")
    if not value.startswith("data:image/") or ";base64," not in value[:64]:
        raise HTTPException(status_code=400, detail="Texture must be an image")
    return value


def _clean_slot(value: str) -> str:
    if value not in SLOTS:
        raise HTTPException(status_code=400, detail=f"Invalid slot '{value}'")
    return value


class BuyItemBody(BaseModel):
    checkout_id: Optional[str] = Field(default=None, max_length=64)   # confirmarile de consum (consumer.py)
    account_password: Optional[str] = Field(default=None, max_length=200)   # cerut DOAR minorilor 16-17 verificati (account_reauth)


class CreateClothesBody(BaseModel):
    """Creeaza un draft gol intr-o categorie. Continutul se adauga separat, dupa render_kind."""
    name: str = Field(min_length=2, max_length=MAX_NAME_CHARS)
    slot: str = Field(min_length=1, max_length=32)
    description: str = Field(default="", max_length=MAX_DESC_CHARS)


class UpdateClothesMetaBody(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=MAX_NAME_CHARS)
    description: Optional[str] = Field(default=None, max_length=MAX_DESC_CHARS)
    price: Optional[int] = Field(default=None, ge=0, le=MAX_PRICE)
    is_public: Optional[bool] = None
    thumbnail_url: Optional[str] = Field(default=None, max_length=MAX_THUMB_CHARS + 100)


class SetGeometryBody(BaseModel):
    """Piesele vin direct din Avatar Item Studio (frontend), ca dict-uri brute -
    validate_parts (din studio_routes.py) le curata si le verifica, la fel ca pentru
    Game Studio. Niciodata citite din colectia studio_models."""
    parts: List[dict] = Field(min_length=1, max_length=MAX_PARTS_PER_ITEM)


class SetTextureBody(BaseModel):
    texture_url: str = Field(max_length=MAX_TEXTURE_CHARS + 100)  # PNG data URL, 585x559, din TextureEditor


class PublishBody(BaseModel):
    price: int = Field(default=0, ge=0, le=MAX_PRICE)
    is_public: bool = True


def _preview(doc: dict) -> dict:
    if doc.get("render_kind") == "texture":
        return {"render_kind": "texture", "has_texture": bool(doc.get("texture_url"))}
    preview = dict(doc.get("object") or {})
    if doc.get("part_count"):
        preview["part_count"] = doc["part_count"]
    preview["render_kind"] = "geometry"
    return preview


def _public_item(doc: dict, owned: bool, seller: Optional[dict] = None) -> dict:
    out = {
        "item_id": doc["item_id"],
        "owner_id": doc["owner_id"],
        "owner_username": doc["owner_username"],
        "name": doc["name"],
        "description": doc.get("description", ""),
        "price": doc["price"],
        "is_public": doc["is_public"],
        "slot": doc["slot"],
        "render_kind": doc["render_kind"],
        "downloads": doc.get("downloads", 0),
        "created_at": doc["created_at"],
        "thumbnail_url": doc.get("thumbnail_url"),
        "owned": owned,
        "has_content": bool(doc.get("model") or doc.get("texture_url")),
        "preview": _preview(doc),
    }
    if seller is not None:
        out["seller"] = seller      # informatii publice ale vanzatorului (DSA Art. 30(7)), vezi merchants.public_seller_info
    return out


def _owner_content(doc: dict) -> dict:
    out: dict = {}
    if doc.get("render_kind") == "texture":
        if doc.get("texture_url"):
            out["texture_url"] = doc["texture_url"]
    else:
        if "object" in doc:
            out["object"] = doc["object"]
        model = doc.get("model")
        if isinstance(model, dict) and isinstance(model.get("parts"), list):
            out["parts"] = model["parts"]
    return out


def make_clothes_router(get_current_user, db) -> APIRouter:
    router = APIRouter(prefix="/clothes", tags=["clothes"])
    indexes_ready = False

    async def ensure_indexes() -> None:
        nonlocal indexes_ready
        if indexes_ready:
            return
        try:
            await db.clothes_items.create_index("item_id", unique=True)
            await db.clothes_items.create_index([("is_public", 1), ("slot", 1), ("downloads", -1)])
            await db.clothes_items.create_index([("owner_id", 1), ("created_at", -1)])
            await db.clothes_items.create_index([("name", "text"), ("description", "text")])
            await db.clothes_purchases.create_index([("user_id", 1), ("item_id", 1)], unique=True)
            indexes_ready = True
        except Exception:  # noqa: BLE001
            log.warning("could not create clothes indexes", exc_info=True)

    async def get_item(item_id: str) -> dict:
        it = await db.clothes_items.find_one({"item_id": item_id}, {"_id": 0})
        if not it:
            raise HTTPException(status_code=404, detail="Item not found")
        return it

    async def get_own_item(item_id: str, current: dict) -> dict:
        it = await get_item(item_id)
        if it.get("delisted"):
            raise HTTPException(status_code=404, detail="Item not found")
        if it["owner_id"] != current["user_id"] and not current.get("is_platform_admin"):
            raise HTTPException(status_code=403, detail="Not the owner")
        if it.get("moderation_state"):
            raise HTTPException(status_code=403, detail={"code": "item_moderated", "message": "This item was moderated"})
        return it

    async def seller_gate(seller_id: str) -> None:
        """DSA Art. 30: vanzarea comerciala (pret > 0, public) cere statut de vanzator declarat si, pentru comercianti, datele complete."""
        try:
            await MER.require_sale_eligibility(db, seller_id)
        except MER.MerchantError as e:
            raise HTTPException(status_code=e.status, detail=e.detail())

    async def owns(user_id: str, item: dict) -> bool:
        if item["owner_id"] == user_id:
            return True
        if item["price"] == 0 and item["is_public"]:
            return True
        return await db.clothes_purchases.find_one({"user_id": user_id, "item_id": item["item_id"], "pending": {"$ne": True}, "revoked": {"$ne": True}}, {"_id": 0}) is not None

    async def owned_set(user_id: str, docs: list[dict]) -> set:
        """Itemele din `docs` detinute de user - o singura interogare (inainte: N+1 prin owns())."""
        def free_or_mine(d: dict) -> bool:
            return d["owner_id"] == user_id or (d["price"] == 0 and d["is_public"])
        candidates = [d["item_id"] for d in docs if not free_or_mine(d)]
        bought: set = set()
        if candidates:
            rows = await db.clothes_purchases.find(
                {"user_id": user_id, "item_id": {"$in": candidates}, "pending": {"$ne": True}, "revoked": {"$ne": True}}, {"_id": 0, "item_id": 1}
            ).to_list(len(candidates))
            bought = {r["item_id"] for r in rows}
        return {d["item_id"] for d in docs if free_or_mine(d) or d["item_id"] in bought}

    def visible(item: dict, current: dict) -> bool:
        if item["is_public"]:
            return True
        return item["owner_id"] == current["user_id"] or bool(current.get("is_platform_admin"))

    # ---------- categorii ----------

    @router.get("/slots")
    async def list_slots():
        return {"slots": [{"key": k, "label": v, "render_kind": render_kind_for_slot(k)} for k, v in SLOTS.items()]}

    # ---------- listare / cautare ----------

    @router.get("/items")
    async def list_items(q: Optional[str] = None, mine: bool = False, slot: Optional[str] = None, current=Depends(get_current_user)):
        await ensure_indexes()
        query: dict = {"delisted": {"$ne": True}}
        if mine:
            query["owner_id"] = current["user_id"]
        else:
            query["is_public"] = True
        if slot:
            query["slot"] = _clean_slot(slot)
        if q:
            query["$text"] = {"$search": q}
        cursor = db.clothes_items.find(query, {"_id": 0}).sort(
            [("score", {"$meta": "textScore"})] if q else [("downloads", -1), ("created_at", -1)]
        ).limit(50)
        docs = await cursor.to_list(50)
        owned = await owned_set(current["user_id"], docs)
        sellers = await MER.seller_info_for_items(db, [d["owner_id"] for d in docs])
        return {"items": [_public_item(d, d["item_id"] in owned, sellers.get(d["owner_id"])) for d in docs]}

    # ---------- creare (draft) ----------

    @router.post("/items")
    async def create_item(body: CreateClothesBody, current=Depends(get_current_user)):
        await ensure_indexes()
        slot = _clean_slot(body.slot)
        doc = {
            "item_id": new_id("cloth_"),
            "owner_id": current["user_id"],
            "owner_username": current["username"],
            "name": body.name,
            "description": body.description,
            "price": 0,
            "is_public": False,  # draft: nu apare in Shop pana la /publish
            "slot": slot,
            "render_kind": render_kind_for_slot(slot),
            "downloads": 0,
            "created_at": now_utc(),
            "updated_at": now_utc(),
        }
        await db.clothes_items.insert_one(doc)
        return {"item": _public_item(doc, True)}

    # ---------- continut ----------

    @router.patch("/items/{item_id}/geometry")
    async def set_geometry(item_id: str, body: SetGeometryBody, current=Depends(get_current_user)):
        it = await get_own_item(item_id, current)
        if it["render_kind"] != "geometry":
            raise HTTPException(status_code=400, detail=f"'{it['slot']}' items use a texture, not geometry")
        try:
            parts = validate_parts(body.parts)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        count = shape_count(parts)
        if count == 0:
            raise HTTPException(status_code=400, detail="Add at least one shape before saving")
        updates = {
            "model": {"parts": parts},
            "part_count": count,
            "object": summary_object(parts),
            "updated_at": now_utc(),
        }
        await db.clothes_items.update_one({"item_id": item_id}, {"$set": updates})
        it2 = await get_item(item_id)
        return {"item": _public_item(it2, True) | _owner_content(it2)}

    @router.patch("/items/{item_id}/texture")
    async def set_texture(item_id: str, body: SetTextureBody, current=Depends(get_current_user)):
        it = await get_own_item(item_id, current)
        if it["render_kind"] != "texture":
            raise HTTPException(status_code=400, detail=f"'{it['slot']}' items use geometry, not a texture")
        texture = _clean_texture(body.texture_url)
        await db.clothes_items.update_one(
            {"item_id": item_id},
            {"$set": {"texture_url": texture, "updated_at": now_utc()}},
        )
        it2 = await get_item(item_id)
        return {"item": _public_item(it2, True) | _owner_content(it2)}

    # ---------- meta (nume/descriere/pret/vizibilitate/thumbnail) ----------

    @router.patch("/items/{item_id}")
    async def update_meta(item_id: str, body: UpdateClothesMetaBody, current=Depends(get_current_user)):
        existing_item = await get_own_item(item_id, current)
        # Acelasi control ca /publish: un item fara continut nu poate deveni public (altfel
        # cumparatorii ar plati pentru un item gol).
        if body.is_public and not (existing_item.get("model") or existing_item.get("texture_url")):
            raise HTTPException(status_code=400, detail="Add content before making this item public")
        updates: dict = {}
        if body.name is not None:
            updates["name"] = body.name
        if body.description is not None:
            updates["description"] = body.description
        if body.price is not None:
            updates["price"] = body.price
        if body.is_public is not None:
            updates["is_public"] = body.is_public
        if body.thumbnail_url is not None:
            updates["thumbnail_url"] = _clean_thumbnail(body.thumbnail_url)
        if ("price" in updates or "is_public" in updates) and updates.get("price", existing_item["price"]) > 0 and updates.get("is_public", existing_item["is_public"]):
            await seller_gate(existing_item["owner_id"])
        if updates:
            updates["updated_at"] = now_utc()
            await db.clothes_items.update_one({"item_id": item_id}, {"$set": updates})
        it2 = await get_item(item_id)
        return {"item": _public_item(it2, True) | _owner_content(it2)}

    # ---------- publicare ----------

    @router.post("/items/{item_id}/publish")
    async def publish_item(item_id: str, body: PublishBody, current=Depends(get_current_user)):
        it = await get_own_item(item_id, current)
        has_content = bool(it.get("model") or it.get("texture_url"))
        if not has_content:
            kind_hint = "geometry (build it in the item editor)" if it["render_kind"] == "geometry" else "a texture"
            raise HTTPException(status_code=400, detail=f"Add {kind_hint} before publishing")
        if body.price > 0 and body.is_public:
            await seller_gate(it["owner_id"])
        await db.clothes_items.update_one(
            {"item_id": item_id},
            {"$set": {"price": body.price, "is_public": body.is_public, "updated_at": now_utc()}},
        )
        it2 = await get_item(item_id)
        return {"item": _public_item(it2, True)}

    # ---------- detaliu / stergere / cumparare ----------

    @router.get("/items/{item_id}")
    async def get_item_detail(item_id: str, current=Depends(get_current_user)):
        it = await get_item(item_id)
        # owns() INAINTE de visible(): cine a platit pastreaza accesul si dupa ce itemul devine privat
        is_owned = await owns(current["user_id"], it)
        if it.get("moderation_state") == "removed" and it["owner_id"] != current["user_id"]:
            raise HTTPException(status_code=404, detail="Item not found")
        if it.get("delisted") and not (is_owned and it["owner_id"] != current["user_id"]):
            raise HTTPException(status_code=404, detail="Item not found")   # retras: doar cumparatorii il mai vad
        if not is_owned and not visible(it, current):
            raise HTTPException(status_code=403, detail="This item is private")
        result = _public_item(it, is_owned, (await MER.seller_info_for_items(db, [it["owner_id"]])).get(it["owner_id"]))
        if is_owned:
            result.update(_owner_content(it))
        return {"item": result}

    @router.delete("/items/{item_id}")
    async def delete_item(item_id: str, current=Depends(get_current_user)):
        await get_own_item(item_id, current)
        # RUG-PULL: un item deja vandut nu se sterge (cumparatorii ar pierde ce au platit, fara rambursare);
        # e doar retras din Shop. Fara cumparari: stergere reala.
        if await db.clothes_purchases.find_one({"item_id": item_id}, {"_id": 1}):
            await db.clothes_items.update_one(
                {"item_id": item_id},
                {"$set": {"delisted": True, "is_public": False, "delisted_at": now_utc(), "updated_at": now_utc()}})
            return {"ok": True, "delisted": True}
        await db.clothes_items.delete_one({"item_id": item_id})
        return {"ok": True}

    @router.post("/items/{item_id}/buy")
    async def buy_item(item_id: str, current=Depends(get_current_user), body: Optional[BuyItemBody] = None):
        await ensure_indexes()
        it = await get_item(item_id)
        if it.get("moderation_state"):
            raise HTTPException(status_code=404, detail="Item not found")
        if it.get("delisted"):
            raise HTTPException(status_code=404, detail="Item not found")
        if it["owner_id"] == current["user_id"]:
            raise HTTPException(status_code=400, detail="You already own this item")
        # Cine a PLATIT deja pastreaza accesul chiar daca autorul a facut itemul privat intre timp
        # (inainte, visible() rula primul si il respingea cu 403).
        if await db.clothes_purchases.find_one({"user_id": current["user_id"], "item_id": item_id, "pending": {"$ne": True}, "revoked": {"$ne": True}}, {"_id": 1}):
            return {"ok": True, "already_owned": True}
        if await db.clothes_purchases.find_one({"user_id": current["user_id"], "item_id": item_id, "revoked": True}, {"_id": 1}):
            raise HTTPException(status_code=409, detail={"code": "purchase_refunded", "message": "This purchase was refunded; contact support to buy it again"})
        if not visible(it, current):
            raise HTTPException(status_code=403, detail="This item is private")

        price = it["price"]
        if price > 0:
            await seller_gate(it["owner_id"])      # vanzator fara statut/date complete: achizitia nu se poate face
        purchase_row = {"user_id": current["user_id"], "item_id": item_id, "purchased_at": now_utc()}
        # autorul trebuie sa existe si sa nu fie in curs de stergere: altfel creditul s-ar pierde
        author = await db.users.find_one({"user_id": it["owner_id"]}, {"_id": 0, "deletion_state": 1})
        if price > 0 and (author is None or author.get("deletion_state")):   # `{}` (autor fara camp) e valid: nu `not author`
            raise HTTPException(status_code=409, detail="This item is no longer available")

        if price <= 0:
            try:
                await db.clothes_purchases.insert_one(purchase_row)
            except DuplicateKeyError:  # dublu-click / retry: indexul unic (user_id, item_id) arbitreaza
                return {"ok": True, "already_owned": True}
            await db.clothes_items.update_one({"item_id": item_id}, {"$inc": {"downloads": 1}})
            return {"ok": True, "already_owned": False}

        # Community 16+: minorul 16-17 verificat reintroduce parola contului la fiecare cumparare (18+ nu); verificat pe server
        from astran_sandbox import account_reauth as _reauth
        from astran_sandbox import age_entitlement_service as _ENT
        await _reauth.require(current, _ENT.F_SHOP_PURCHASE, body.account_password if body else None)
        # CONSUM: fara cele doua confirmari valide NU se face achizitia
        try:
            ctx = await CONS.require_checkout(db, current, "clothes_item", item_id, body.checkout_id if body else None, hard=True)
        except CONS.ConsumerError as e:
            raise HTTPException(status_code=e.status, detail=e.detail())
        fee, author_share = split_price(price)
        tx_buyer = {
            "tx_id": new_id("tx_"), "user_id": current["user_id"], "counterparty_id": it["owner_id"],
            "type": "clothes_purchase", "item_id": item_id, "amount": price, "fee": fee, "net": price,
            "status": "completed", "timestamp": now_utc(), "reference": f"clothes:{it['name']}",
        }
        tx_seller = {
            "tx_id": new_id("tx_"), "user_id": it["owner_id"], "counterparty_id": current["user_id"],
            "type": "clothes_sale", "amount": author_share, "fee": fee, "net": author_share,
            "status": "completed", "timestamp": now_utc(), "reference": f"clothes:{it['name']}",
        }

        # Debit + credit autor + ledger + randul de purchase NU mai sunt pasi independenti: intentia
        # se scrie INTAI in jurnal (money.py), iar fiecare pas e idempotent. Daca procesul pica dupa
        # debit, task-ul de recuperare termina operatia (autorul e platit, ledger-ul scris); daca pica
        # inainte de debit, randul de purchase rezervat se sterge (nu ramane item gratis).
        # Randul de purchase se rezerva INAINTE de debit: indexul unic (user_id, item_id) opreste
        # dubla cumparare concurenta fara sa taxeze doua ori.
        order_doc, checkout_upd = CONS.build_order(ctx, current, tx_buyer["tx_id"], "astrans")
        tx_buyer["order_id"] = order_doc["order_id"]
        op_id = money.new_op_id("clothes_")
        await money.begin(
            db, op_id=op_id, kind="clothes_purchase", payer_id=current["user_id"], amount=price,
            credits=[{"user_id": it["owner_id"], "amount": author_share}],
            inserts=[{"collection": "astran_ledger", "doc": tx_buyer}, {"collection": "astran_ledger", "doc": tx_seller}, {"collection": CONS.COL_ORDERS, "doc": order_doc}],
            reservations=[{"collection": "clothes_purchases", "filter": {"user_id": current["user_id"], "item_id": item_id, "op_id": op_id}}],
            updates=[{"collection": "clothes_purchases", "filter": {"user_id": current["user_id"], "item_id": item_id, "op_id": op_id},
                      "update": {"$unset": {"pending": ""}}}] + ([checkout_upd] if checkout_upd else []),
        )
        # randul poarta op_id: rollback/recuperarea sterg DOAR randul acestei operatii, niciodata
        # randul altei cereri concurente (care ar fi castigat indexul unic)
        purchase_row["op_id"] = op_id
        purchase_row["pending"] = True   # invizibil pentru owns() pana cand plata e finalizata
        try:
            await db.clothes_purchases.insert_one(purchase_row)
        except DuplicateKeyError:
            await money.rollback(db, op_id, "already owned")
            return {"ok": True, "already_owned": True}
        # Orice ALTA eroare de DB NU mai e raportata ca "already_owned" (inainte `except Exception`
        # inghitea orice): se propaga ca 500, iar op-ul ramas fara debit e abandonat de recuperare.
        except Exception:
            await money.rollback(db, op_id, "could not reserve purchase")
            raise

        try:
            outcome = await money.run(db, op_id)
        except money.MoneyOpFailed:
            raise HTTPException(status_code=503, detail="Purchase could not be completed, try again")
        if outcome == "insufficient":
            # run() a anulat deja totul si a sters rezervarea: userul poate reincerca dupa ce adauga Astrans
            raise HTTPException(status_code=402, detail="Insufficient Astrans balance")

        await db.clothes_items.update_one({"item_id": item_id}, {"$inc": {"downloads": 1}})
        await CONS.send_confirmation(db, order_doc, current)   # email pe suport durabil (best-effort)
        return {"ok": True, "already_owned": False, "order": CONS.public_order(order_doc)}

    @router.get("/mine/purchases")
    async def my_purchases(current=Depends(get_current_user)):
        await ensure_indexes()
        cursor = db.clothes_purchases.find({"user_id": current["user_id"], "pending": {"$ne": True}, "revoked": {"$ne": True}}, {"_id": 0}).sort("purchased_at", -1).limit(200)
        purchases = await cursor.to_list(200)
        item_ids = [p["item_id"] for p in purchases]
        if not item_ids:
            return {"items": []}
        docs = await db.clothes_items.find({"item_id": {"$in": item_ids}}, {"_id": 0}).to_list(200)
        idx = {d["item_id"]: d for d in docs}
        return {"items": [_public_item(idx[i], True) for i in item_ids if i in idx and idx[i].get("moderation_state") != "removed"]}

    @router.get("/mine/drafts")
    async def my_drafts(current=Depends(get_current_user)):
        """Itemele proprii, publicate sau nu - pentru ecranul 'itemele mele' din Create."""
        await ensure_indexes()
        cursor = db.clothes_items.find({"owner_id": current["user_id"], "delisted": {"$ne": True}}, {"_id": 0}).sort("updated_at", -1).limit(200)
        docs = await cursor.to_list(200)
        return {"items": [_public_item(d, True) for d in docs]}

    return router