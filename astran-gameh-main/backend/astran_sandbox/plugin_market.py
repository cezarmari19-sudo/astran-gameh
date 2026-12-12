"""Plugin-uri facute de alti utilizatori (faza 2): publicare cu APROBARE de admin, cautare, instalare, raportare, retragere.

Principii (platforma are utilizatori minori si obligatii DSA):
 * PRE-MODERARE: un plugin trimis la review ramane `pending` si NU apare public pana nu-l aproba un admin. Un snapshot imuabil al
   versiunii trimise (listing) e ce vede adminul si ce se instaleaza; editarea ulterioara a plugin-ului autorului NU schimba
   listarea aprobata (fara "bait and switch": se retrimite si se re-aproba).
 * INSTALARE = COPIE in lista utilizatorului (cu `origin`), nu o referinta: ce ai instalat nu se schimba de la distanta.
 * Un plugin nu poate face nimic singur: ruleaza izolat, fara retea, iar utilizatorul vede un rezumat si apasa Apply (vezi
   frontend/src/studio/pluginOps.ts). Permisiunile cerute se arata inainte de instalare; `scene.delete` e marcat "riscant" in UI.
 * DSA: raportarile / notificarile despre un plugin PUBLICAT merg prin fluxul DSA EXISTENT al platformei (moderation_service, tinta
   "plugin"): dovezi (inclusiv codul), decizie cu motivare (Art. 17) catre autor, plangere interna (Art. 20), jurnal de audit si raport
   de transparenta. Respingerea unui plugin aflat in review si suspendarea unui plugin publicat sunt TOT decizii DSA (nu note de admin),
   iar copiile deja instalate ale unui plugin eliminat se dezactiveaza (reversibil la o plangere admisa). Aici doar APROBAREA e o simpla
   actiune de personal.
 * VARSTA: publica plugin-uri doar utilizatorii din grupele 16+ si 18+ (vezi publish_age_check); varsta vine din calculul serverului.
Doar logica + acces la baza de date (db trimis ca parametru); rutele sunt in routes.py.
"""
from __future__ import annotations

import secrets
from datetime import datetime, timezone
from typing import Any, Optional

from . import plugins as _plugins

STATUSES = ("pending", "approved", "rejected", "suspended", "removed", "withdrawn", "superseded")
PUBLISH_BANDS = ("16_17", "18_plus")          # grupele de varsta care au voie sa publice plugin-uri (under_16 nu)
MAX_NOTE = 500
MAX_MARKET = 500                       # plafon de citire (cautarea se face in aplicatie pe cele aprobate)
_ID_PREFIX = "lst_"


def _now(now: Optional[datetime]) -> datetime:
    return now or datetime.now(timezone.utc)


def _clean_text(v: Any, limit: int, what: str, required: bool = False) -> str:
    s = " ".join(str(v).split())[:limit] if isinstance(v, str) else ""
    if required and not s:
        raise ValueError(f"{what} is required")
    return s


def summarize(doc: dict) -> dict:
    return {k: doc.get(k) for k in ("listing_id", "plugin_id", "name", "description", "permissions", "version", "author", "installs", "status", "submitted_at")}


def detail(doc: dict) -> dict:
    return {**summarize(doc), "source": doc.get("source", ""), "review": doc.get("review")}


def publish_age_check(band: Any, limited: bool = False, restricted: bool = False) -> tuple:
    """Poarta de varsta pentru PUBLICARE (instalarea si folosirea raman permise conform regulilor existente). `band` vine din calculul
    serverului (age_policy.evaluate_access), niciodata din clientul. Intoarce (ok, motiv)."""
    if restricted or limited:
        return False, "Your account has limited features until verification is complete."
    if band not in PUBLISH_BANDS:
        return False, "Only users aged 16 and over can publish plugins."
    return True, ""


async def submit_listing(db, plugin: dict, author_name: str, now: Optional[datetime] = None) -> dict:
    """Snapshot imuabil al versiunii curente, in asteptarea aprobarii. Un singur review activ pe plugin."""
    pid, owner = plugin["plugin_id"], plugin["owner_id"]
    if plugin.get("origin"):
        raise ValueError("You can't publish a plugin you installed from someone else")
    existing = await db.plugin_listings.find({"plugin_id": pid, "owner_id": owner}, {"_id": 0, "status": 1, "version": 1}).to_list(200)
    if any(d["status"] == "pending" for d in existing):
        raise ValueError("This plugin is already waiting for review")
    if any(d["status"] == "approved" and d.get("version") == plugin.get("version") for d in existing):
        raise ValueError("This version is already published")
    t = _now(now)
    doc = {
        "listing_id": _ID_PREFIX + secrets.token_hex(6), "plugin_id": pid, "owner_id": owner,
        "author": _clean_text(author_name, 48, "Author") or "Unknown",
        "name": plugin["name"], "description": plugin.get("description", ""), "permissions": list(plugin.get("permissions", [])),
        "source": plugin["source"], "version": int(plugin.get("version") or 1),
        "status": "pending", "installs": 0, "submitted_at": t, "review": None,
    }
    await db.plugin_listings.insert_one(dict(doc))
    return doc


async def get_listing(db, listing_id: str) -> Optional[dict]:
    if not isinstance(listing_id, str) or not listing_id.startswith(_ID_PREFIX) or len(listing_id) != len(_ID_PREFIX) + 12:
        return None
    return await db.plugin_listings.find_one({"listing_id": listing_id}, {"_id": 0})


async def list_market(db, query: Optional[str] = None, limit: int = 50) -> list:
    """Doar plugin-urile APROBATE. Cautarea (nume / descriere / autor) se face aici, pe cele aprobate."""
    cur = db.plugin_listings.find({"status": "approved"}, {"_id": 0, "source": 0}).sort("submitted_at", -1)
    rows = await cur.to_list(MAX_MARKET)
    q = (query or "").strip().lower()
    if q:
        rows = [r for r in rows if q in f"{r.get('name', '')} {r.get('description', '')} {r.get('author', '')}".lower()]
    return [summarize(r) for r in rows[: max(1, min(int(limit), 100))]]


async def status_by_plugin(db, owner_id: str) -> dict:
    """Pentru lista 'Mine': ultimul listing (dupa data trimiterii) al fiecarui plugin al autorului."""
    rows = await db.plugin_listings.find({"owner_id": owner_id}, {"_id": 0, "source": 0}).sort("submitted_at", -1).to_list(500)
    out: dict = {}
    for r in rows:
        if r["plugin_id"] not in out:
            out[r["plugin_id"]] = {"listing_id": r["listing_id"], "status": r["status"], "version": r.get("version"),
                                   "note": (r.get("review") or {}).get("note"), "moderation_state": r.get("moderation_state")}
    return out


async def approve_listing(db, listing_id: str, staff_id: str, note: Any = "", now: Optional[datetime] = None) -> dict:
    """APROBAREA (singura actiune de personal fara efect restrictiv). Respingerea / suspendarea / eliminarea sunt decizii DSA si se iau
    prin moderation_service.decide (motivare catre autor + drept de plangere), nu de aici. Doar un plugin `pending` poate fi aprobat:
    reinstatarea unui plugin suspendat se face DOAR prin plangere (apel) sau printr-o decizie de moderare noua."""
    doc = await get_listing(db, listing_id)
    if not doc:
        raise LookupError("Listing not found")
    if doc["status"] != "pending":
        raise ValueError(f"Can't approve a listing that is {doc['status']}")
    t = _now(now)
    review = {"by": staff_id, "at": t, "decision": "approve", "note": _clean_text(note, MAX_NOTE, "Note")}
    await db.plugin_listings.update_one({"listing_id": listing_id}, {"$set": {"status": "approved", "review": review}})
    await db.plugin_listings.update_many(     # versiunea noua o inlocuieste pe cea veche aprobata a aceluiasi plugin
        {"plugin_id": doc["plugin_id"], "owner_id": doc["owner_id"], "status": "approved", "listing_id": {"$ne": listing_id}},
        {"$set": {"status": "superseded"}})
    return {**doc, "status": "approved", "review": review}


async def withdraw_plugin(db, owner_id: str, plugin_id: str) -> int:
    """Autorul isi retrage plugin-ul din piata (pending / approved). Un plugin suspendat sau eliminat de moderare NU se poate retrage (ar ocoli plangerea). Copiile deja instalate raman ale utilizatorilor."""
    rows = await db.plugin_listings.find({"plugin_id": plugin_id, "owner_id": owner_id, "status": {"$in": ["pending", "approved"]}},
                                         {"_id": 0, "listing_id": 1}).to_list(200)
    if rows:
        await db.plugin_listings.update_many({"listing_id": {"$in": [r["listing_id"] for r in rows]}}, {"$set": {"status": "withdrawn"}})
    return len(rows)


async def install_listing(db, user_id: str, listing_id: str, now: Optional[datetime] = None) -> dict:
    doc = await get_listing(db, listing_id)
    if not doc or doc["status"] != "approved":
        raise LookupError("Plugin not available")
    clean = {"name": doc["name"], "description": doc.get("description", ""), "permissions": list(doc.get("permissions", [])), "source": doc["source"]}
    # ValueError("Plugin limit reached") vine din create_plugin
    plugin = await _plugins.create_plugin(db, user_id, clean, now=now, extra={
        "origin": {"listing_id": doc["listing_id"], "plugin_id": doc["plugin_id"], "version": doc.get("version"), "author": doc.get("author")},
        "origin_listing_id": doc["listing_id"]})          # camp plat: moderarea dezactiveaza copiile dupa el (moderation_service._apply_effect)
    await db.plugin_listings.update_one({"listing_id": listing_id}, {"$set": {"installs": int(doc.get("installs") or 0) + 1}})
    return plugin


async def admin_queue(db, status: str = "pending", limit: int = 50) -> list:
    if status not in STATUSES:
        raise ValueError("Invalid status")
    rows = await db.plugin_listings.find({"status": status}, {"_id": 0}).sort("submitted_at", 1).to_list(max(1, min(int(limit), 100)))
    return [detail(r) for r in rows]
