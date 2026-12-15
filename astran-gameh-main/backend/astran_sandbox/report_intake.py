"""Raportarea profilurilor, grupurilor si obiectelor din Shop - peste sistemul de moderare EXISTENT (moderation_service).

Nu exista un al doilea sistem: rapoartele ajung in aceeasi colectie `reports` (dovezi, istoric, decizii, Art. 17/20).
Acest modul adauga doar: motivele pe tip de tinta, verificarea tintei pe server, atasamentele, anti-duplicate si
limita persistenta, plus efectele de moderare pentru grupuri si obiecte.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
from datetime import timedelta
from typing import Any, Optional

from . import moderation_service as MS

# motiv -> categoria DSA existenta (categoriile raportului de transparenta raman neschimbate)
REASONS: dict[str, dict[str, str]] = {
    "user": {"harassment_bullying": "harassment", "offensive_language": "hate_speech", "spam_scam": "scam_fraud",
             "sexual_content": "sexual_content", "impersonation": "other", "other": "other"},
    "group": {"deceptive_group": "scam_fraud", "harassment": "harassment", "prohibited_content": "other",
              "spam": "spam", "suspicious_activity": "other", "other": "other"},
    "shop_item": {"inappropriate": "other", "copyright": "ip_infringement", "fraud": "scam_fraud",
                  "misleading_item": "scam_fraud", "spam": "spam", "other": "other"},
}
ALL_REASONS = sorted({r for v in REASONS.values() for r in v})

MAX_ATTACHMENTS = 3
MAX_ATTACHMENT_BYTES = 1_500_000
_MAGIC = {"image/png": (b"\x89PNG\r\n\x1a\n",), "image/jpeg": (b"\xff\xd8\xff",), "image/webp": (b"RIFF",)}

HOURLY_LIMIT, DAILY_LIMIT = 10, 30
COOLDOWN_AFTER_CLOSE = timedelta(hours=24)
SHOP_COLLECTIONS = (("shop_items", "shop_purchases"), ("clothes_items", "clothes_purchases"))


async def ensure_indexes(db) -> None:
    await db.report_attachments.create_index("attachment_id", unique=True)
    await db.report_attachments.create_index("report_id")
    await db.report_dedupe.create_index("key", unique=True)
    await db.reports.create_index([("reporter_id", 1), ("created_at", -1)])
    await db.reports.create_index([("target_type", 1), ("reason_code", 1), ("created_at", -1)])


async def find_shop_item(db, item_id: str) -> tuple[Optional[str], Optional[dict]]:
    for coll, _ in SHOP_COLLECTIONS:
        doc = await db[coll].find_one({"item_id": item_id}, {"_id": 0})
        if doc:
            return coll, doc
    return None, None


async def target_exists(db, target_type: str, target_id: str, current: dict) -> bool:
    """Tinta exista, e vizibila raportorului si nu ii apartine. Tintele ascunse raspund la fel ca cele inexistente."""
    uid = current["user_id"]
    if target_type == "user":
        u = await db.users.find_one({"user_id": target_id}, {"_id": 0, "user_id": 1, "deletion_state": 1})
        return bool(u) and target_id != uid and not u.get("deletion_state")
    if target_type == "group":
        g = await db.groups.find_one({"group_id": target_id}, {"_id": 0})
        return bool(g) and g.get("owner_id") != uid and g.get("moderation_state") != "removed"
    if target_type == "shop_item":
        coll, it = await find_shop_item(db, target_id)
        if not it or it.get("owner_id") == uid or it.get("moderation_state") == "removed":
            return False
        if it.get("is_public") and not it.get("delisted"):
            return True
        purchases = dict(SHOP_COLLECTIONS)[coll]
        return await db[purchases].find_one({"user_id": uid, "item_id": target_id}, {"_id": 0, "item_id": 1}) is not None
    return False


async def owner_of(db, target_type: str, target_id: str) -> Optional[str]:
    if target_type == "group":
        return (await db.groups.find_one({"group_id": target_id}, {"_id": 0, "owner_id": 1}) or {}).get("owner_id")
    return ((await find_shop_item(db, target_id))[1] or {}).get("owner_id")


async def snapshot(db, target_type: str, target_id: str) -> dict:
    """Instantaneu imuabil (lista alba): creatorul poate edita ulterior, dovada ramane."""
    if target_type == "group":
        g = await db.groups.find_one({"group_id": target_id}, {"_id": 0}) or {}
        fields = ("group_id", "name", "description", "owner_id", "logo_url", "age_category", "created_at")
        return {f: g[f] for f in fields if g.get(f) is not None}   # NICIODATA tokenul privat
    coll, it = await find_shop_item(db, target_id)
    if not it:
        return {}
    fields = ("item_id", "owner_id", "owner_username", "name", "description", "price", "is_public", "slot",
              "render_kind", "thumbnail_url", "created_at", "updated_at")
    out = {f: it[f] for f in fields if it.get(f) is not None}
    out["item_kind"] = "clothing" if coll == "clothes_items" else it.get("kind")
    content = {k: it[k] for k in ("files", "model", "object", "texture_url") if it.get(k)}
    if content:
        raw = json.dumps(content, sort_keys=True, default=str)
        out["content_sha256"] = hashlib.sha256(raw.encode()).hexdigest()
        out["content"] = raw[:200_000]
    return out


def target_ref(target_type: str, target_id: str, ev: dict) -> dict:
    keys = ("name", "owner_id", "owner_username", "item_kind", "username", "display_name")
    return {"id": target_id, "type": target_type, **{k: ev[k] for k in keys if ev.get(k)}}


def clean_attachments(items: Any) -> list[dict]:
    if not items:
        return []
    if not isinstance(items, list) or len(items) > MAX_ATTACHMENTS:
        raise MS.ModerationError(422, "attachments_invalid", f"at most {MAX_ATTACHMENTS} images")
    out = []
    for a in items:
        head, sep, b64 = a.partition(",") if isinstance(a, str) else ("", "", "")
        mime = head[5:-7] if head.startswith("data:") and head.endswith(";base64") else None
        if not sep or mime not in _MAGIC or len(b64) > MAX_ATTACHMENT_BYTES * 4 // 3 + 8:
            raise MS.ModerationError(422, "attachment_invalid", "PNG, JPEG or WEBP image up to 1.5 MB")
        try:
            raw = base64.b64decode(b64, validate=True)
        except (binascii.Error, ValueError):
            raise MS.ModerationError(422, "attachment_invalid", "invalid image data")
        if len(raw) > MAX_ATTACHMENT_BYTES or not raw.startswith(_MAGIC[mime]) or (mime == "image/webp" and raw[8:12] != b"WEBP"):
            raise MS.ModerationError(422, "attachment_invalid", "PNG, JPEG or WEBP image up to 1.5 MB")
        out.append({"mime": mime, "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "data_uri": f"data:{mime};base64,{b64}"})
    return out


async def check_quota(db, reporter_id: str) -> None:
    """Limita persistenta (comuna tuturor proceselor si supravietuieste repornirii)."""
    now = MS.now_utc()
    for limit, window in ((HOURLY_LIMIT, timedelta(hours=1)), (DAILY_LIMIT, timedelta(days=1))):
        if await db.reports.count_documents({"reporter_id": reporter_id, "created_at": {"$gte": now - window}}) >= limit:
            raise MS.ModerationError(429, "rate_limited", "too many reports, try again later")


async def _claim(db, key: str, report_id: str) -> None:
    """Revendicare atomica (index unic) a perechii raportor+tinta."""
    for _ in range(2):
        try:
            await db.report_dedupe.insert_one({"key": key, "report_id": report_id, "at": MS.now_utc()})
            return
        except Exception as e:  # noqa: BLE001
            if "Duplicate" not in type(e).__name__ and "E11000" not in str(e):
                raise
        lock = await db.report_dedupe.find_one({"key": key}, {"_id": 0})
        if not lock:
            continue
        prev = await db.reports.find_one({"report_id": lock["report_id"]}, {"_id": 0, "status": 1, "decided_at": 1})
        if prev is None:       # cererea concurenta inca scrie raportul (sau a esuat recent)
            if MS.now_utc() - MS.aware(lock["at"]) < timedelta(minutes=1):
                break
        elif MS.norm_status(prev.get("status")) in (MS.STATUS_PENDING, MS.STATUS_REVIEW):
            break
        elif prev.get("decided_at") and MS.now_utc() - MS.aware(prev["decided_at"]) < COOLDOWN_AFTER_CLOSE:
            break
        await db.report_dedupe.delete_one({"key": key, "report_id": lock["report_id"]})
    raise MS.ModerationError(409, "duplicate_report", "you already reported this")


async def submit_report(db, current: dict, *, target_type: str, target_id: str, reason: str, details: Optional[str] = None,
                        category: Optional[str] = None, attachments: Any = None) -> dict:
    """Raport obisnuit (POST /api/reports). Autorul, proprietarul si categoria se stabilesc pe server."""
    uid = current["user_id"]
    reason = (reason or "").strip()
    if not reason:
        raise MS.ModerationError(400, "reason_required", "Reason is required")
    reason_code = None
    if target_type in REASONS:
        if reason in REASONS[target_type]:
            reason_code, category = reason, REASONS[target_type][reason]
        elif target_type != "user":          # clientii vechi trimit text liber pentru "user": ramane acceptat
            raise MS.ModerationError(422, "reason_invalid", "unknown reason")
    details = (details or "").strip() or None
    if reason_code == "other" and (not details or len(details) < 10):
        raise MS.ModerationError(422, "details_required", "describe the problem (at least 10 characters)")
    files = clean_attachments(attachments)
    await check_quota(db, uid)
    rid = MS.new_id("rep_")
    key = f"{uid}|{target_type}|{target_id}"
    await _claim(db, key, rid)
    doc = {"report_id": rid, "reporter_id": uid, "target_type": target_type, "target_id": target_id, "reason": reason,
           "reason_code": reason_code, "details": details, "status": "open", "created_at": MS.now_utc(),
           "attachment_count": len(files)}
    try:
        receipt = await MS.register_report(db, doc, kind=MS.KIND_RULE, category=category)
    except Exception:
        if not await db.reports.find_one({"report_id": rid}, {"_id": 1}):
            await db.report_dedupe.delete_one({"key": key, "report_id": rid})
        raise
    for f in files:
        await db.report_attachments.insert_one({"attachment_id": MS.new_id("att_"), "report_id": rid, "uploader_id": uid,
                                                "created_at": MS.now_utc(), **f})
    return {"report_id": rid, "receipt": receipt}


# ------------------------------------------------------------------------------------------------ efecte de moderare
async def apply_content_action(db, restrict: bool, target_type: str, target_id: str, decision_id: str) -> dict:
    state = "restricted" if restrict else "removed"
    mark = {"moderation_state": state, "moderation_decision_id": decision_id}
    if target_type == "group":
        if not await db.groups.find_one({"group_id": target_id}, {"_id": 1}):
            raise MS.ModerationError(404, "content_not_found")
        await db.groups.update_one({"group_id": target_id}, {"$set": mark})
        return {"collection": "groups"}
    coll, it = await find_shop_item(db, target_id)
    if not it:
        raise MS.ModerationError(404, "content_not_found")
    await db[coll].update_one({"item_id": target_id}, {"$set": {**mark, "is_public": False}})
    return {"collection": coll, "previous": {"is_public": it.get("is_public")}}


async def revert_content_action(db, effect: dict, target_id: str, decision_id: str) -> None:
    coll = effect["collection"]
    upd: dict = {"$unset": {"moderation_state": "", "moderation_decision_id": ""}}
    if coll != "groups":
        upd["$set"] = {"is_public": bool((effect.get("previous") or {}).get("is_public"))}
    key = "group_id" if coll == "groups" else "item_id"
    await db[coll].update_one({key: target_id, "moderation_decision_id": decision_id}, upd)
