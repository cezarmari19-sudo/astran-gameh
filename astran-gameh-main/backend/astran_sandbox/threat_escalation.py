"""Escaladare pentru amenintarile blocate (avertismente -> mute temporar de chat -> revizuire umana).

PRINCIPIU: un singur mesaj ambiguu NU duce niciodata la blocarea contului. Aici NU exista suspendare/ban automat:
  * strike 1            -> avertisment (mesajul e blocat, utilizatorul e informat)
  * strike 2            -> ultim avertisment
  * strike >= 3 (30 zile) SAU o amenintare `credible` (semne de realitate: "stiu unde locuiesti", timp concret, arma)
                        -> mute TEMPORAR de chat (`users.chat_muted_until`, respectat de chatul din joc, DM si grupuri) +
                           eveniment in `moderation_audit_log` + `needs_review=True`: decizia finala (suspendare, ban) o ia
                           un moderator uman prin moderation_service (cu expunere de motive + drept de contestatie).
  * `direct` + `ambiguous` NU se pedepsesc singure; doar `direct`/`credible` BLOCATE conteaza ca strike.

CE SE STOCHEAZA (`chat_threat_events`): user_id, suprafata (game_chat|dm|group_chat|group_text|state), severitate, scor,
etichete tehnice, data. NU se stocheaza textul mesajului (minimizare GDPR); evidenta pentru moderator vine din raportarea
explicita a mesajului (db.reports). Retentie: TTL 90 de zile.

Esecul acestui modul (DB indisponibil) NU deblocheaza mesajul: mesajul ramane refuzat; doar escaladarea nu se aplica.
"""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

from astran_sandbox.threat_detector import SEV_CREDIBLE, ThreatVerdict

log = logging.getLogger("astran.threat_escalation")

STRIKE_WINDOW = timedelta(days=30)
EVENT_TTL_SECONDS = 90 * 24 * 3600
MUTE_ON_REPEAT = timedelta(hours=1)
MUTE_ON_CREDIBLE = timedelta(hours=24)

LEVEL_WARNING, LEVEL_FINAL_WARNING, LEVEL_MUTED = "warning", "final_warning", "muted"
SURFACES = ("game_chat", "dm", "group_chat", "group_text", "state")


def strike_threshold() -> int:
    try:
        return max(2, int(os.environ.get("ASTRAN_THREAT_STRIKE_THRESHOLD", "3")))
    except ValueError:
        return 3


@dataclass(frozen=True)
class Escalation:
    level: str                       # warning | final_warning | muted
    strikes: int
    muted_until: Optional[datetime] = None
    needs_review: bool = False


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: Any) -> Optional[datetime]:
    if not isinstance(dt, datetime):
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


class ThreatLedger:
    """db = obiectul Motor. `clock` injectabil pentru teste."""

    def __init__(self, db: Any, clock: Callable[[], datetime] = _now) -> None:
        self._db = db
        self._clock = clock
        self._indexed = False

    async def _ensure_indexes(self) -> None:
        if self._indexed:
            return
        self._indexed = True
        try:
            await self._db.chat_threat_events.create_index([("user_id", 1), ("at", -1)])
            await self._db.chat_threat_events.create_index("at", expireAfterSeconds=EVENT_TTL_SECONDS)
        except Exception:  # noqa: BLE001 - indexul lipsa nu opreste escaladarea
            log.warning("chat_threat_events: indexurile nu au putut fi create", exc_info=True)

    async def record(self, user_id: str, surface: str, verdict: ThreatVerdict) -> Escalation:
        """Inregistreaza un mesaj BLOCAT si intoarce nivelul de escaladare. Ridica exceptia DB (apelantul o prinde)."""
        await self._ensure_indexes()
        now = self._clock()
        credible = verdict.severity == SEV_CREDIBLE
        await self._db.chat_threat_events.insert_one({
            "event_id": "cte_" + os.urandom(8).hex(), "user_id": user_id, "surface": surface if surface in SURFACES else "other",
            "severity": verdict.severity, "score": verdict.score, "reasons": list(verdict.reasons), "at": now,
        })
        recent = await self._db.chat_threat_events.find(
            {"user_id": user_id, "at": {"$gte": now - STRIKE_WINDOW}}, {"_id": 0, "event_id": 1},
        ).to_list(1000)
        strikes = len(recent)
        if credible or strikes >= strike_threshold():
            duration = MUTE_ON_CREDIBLE if (credible or strikes > strike_threshold()) else MUTE_ON_REPEAT
            until = await self._apply_mute(user_id, now + duration)
            await self._open_review(user_id, surface, verdict, strikes)
            return Escalation(LEVEL_MUTED, strikes, until, needs_review=True)
        return Escalation(LEVEL_FINAL_WARNING if strikes == strike_threshold() - 1 else LEVEL_WARNING, strikes)

    async def _apply_mute(self, user_id: str, until: datetime) -> datetime:
        """Mute-ul se aplica pe `users.chat_muted_until` (aceeasi cale ca mute-ul de admin). Nu scurtam un mute existent mai lung."""
        doc = await self._db.users.find_one({"user_id": user_id}, {"_id": 0, "chat_muted_until": 1}) or {}
        existing = _aware(doc.get("chat_muted_until"))
        final = max(until, existing) if existing else until
        await self._db.users.update_one({"user_id": user_id}, {"$set": {"chat_muted_until": final}})
        return final

    async def _open_review(self, user_id: str, surface: str, verdict: ThreatVerdict, strikes: int) -> None:
        """Marcheaza pentru moderator (jurnal de audit cu lant de hash). NU suspenda contul."""
        try:
            from astran_sandbox import moderation_service as MOD
            await MOD.audit(
                self._db, event_type="chat_threat_escalated", actor_id=None, actor_role="system", action="chat_mute",
                reasoning=f"Blocked threat ({verdict.severity}); {strikes} strike(s) in {STRIKE_WINDOW.days} days; human review required.",
                outcome="needs_review", details={"user_id": user_id, "surface": surface, "severity": verdict.severity,
                                                 "score": verdict.score, "reasons": list(verdict.reasons)},
            )
        except Exception:  # noqa: BLE001 - jurnalul esuat nu anuleaza mute-ul deja aplicat
            log.warning("threat_escalation: jurnalul de audit a esuat", exc_info=True)
