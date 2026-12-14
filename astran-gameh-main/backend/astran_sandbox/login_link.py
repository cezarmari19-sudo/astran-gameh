"""Legarea loginului prin link (?session_id=...) de dispozitivul care l-a inceput.

Fara aceasta legare, ORICINE putea trimite un link cu propriul session_id, iar aplicatia victimei se conecta
la contul lui (login CSRF / schimbare de cont).

  - login_state: apare in adresa de intoarcere (vizibil in URL);
  - verifier: ramane DOAR pe dispozitiv si se trimite in corpul cererii.
Pe server se pastreaza numai hash-urile. Incercarea expira in 10 minute si se consuma atomic (o singura data).
Un session_id al brokerului este acceptat o singura data.
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone

ATTEMPT_TTL_MINUTES = 10
USED_SESSION_TTL_DAYS = 30


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


async def ensure_indexes(db) -> None:
    await db.login_attempts.create_index("state_hash", unique=True)
    await db.login_attempts.create_index("expires_at", expireAfterSeconds=0)
    await db.used_login_sessions.create_index("session_hash", unique=True)
    await db.used_login_sessions.create_index("expires_at", expireAfterSeconds=0)


async def start(db, previous_verifier: str | None = None) -> dict:
    # o cerere noua invalideaza incercarea anterioara a aceluiasi dispozitiv
    if previous_verifier:
        await db.login_attempts.delete_one({"verifier_hash": _hash(previous_verifier)})
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    await db.login_attempts.insert_one({
        "state_hash": _hash(state), "verifier_hash": _hash(verifier),
        "expires_at": _now() + timedelta(minutes=ATTEMPT_TTL_MINUTES),
    })
    return {"login_state": state, "verifier": verifier, "expires_in": ATTEMPT_TTL_MINUTES * 60}


async def consume(db, state: str | None, verifier: str | None) -> bool:
    """True doar pentru PRIMA folosire a unei incercari valide (delete_one este atomic in MongoDB)."""
    if not state or not verifier:
        return False
    res = await db.login_attempts.delete_one(
        {"state_hash": _hash(state), "verifier_hash": _hash(verifier), "expires_at": {"$gt": _now()}})
    return res.deleted_count == 1


async def claim_session_id(db, session_id: str, duplicate_error) -> bool:
    """False daca session_id-ul brokerului a mai fost prezentat."""
    try:
        await db.used_login_sessions.insert_one(
            {"session_hash": _hash(session_id), "expires_at": _now() + timedelta(days=USED_SESSION_TTL_DAYS)})
    except duplicate_error:
        return False
    return True
