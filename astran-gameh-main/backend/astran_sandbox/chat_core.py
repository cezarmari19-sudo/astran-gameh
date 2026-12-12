"""Chatul din joc (per instanta de joc), peste WebSocket-ul din backend/realtime.py.
Modul fara dependinte externe (doar stdlib), ca sa poata fi testat fara FastAPI/Mongo/Redis -
toate accesele la date (user, blocari, rapoarte, reguli) intra prin functii injectate.

============================================================================
PROTOCOL (JSON peste acelasi WebSocket ca pozitiile - vezi realtime.py)
============================================================================
Client -> server:
    {"t": "chat", "text": "salut", "cid": "<id local, max 40 car., pt. a recunoaste ecoul>"}
    {"t": "chat_report", "id": "<id mesaj>", "reason": "harassment|spam|inappropriate|other"}
Server -> client:
    {"t": "chat_info", "mode": "under_18"|"adult_18", "max_len": 200}      (la conectare; informativ)
    {"t": "chat_history", "messages": [<chat>, ...]}                        (la conectare)
    {"t": "chat", "id", "ts", "user_id", "username", "text", "cid"?}        ("cid" doar la expeditor)
    {"t": "chat_error", "code": "empty|too_long|invalid|rate_limited|duplicate|muted|unavailable",
                        "cid"?, "retry_ms"?}
    {"t": "chat_report_ack", "id": "..."}

============================================================================
GARANTII DE SECURITATE (toate aplicate PE SERVER)
============================================================================
* Identitatea expeditorului (user_id, username) vine din token-ul verificat la handshake -
  campurile "user_id"/"username"/"ts"/"id" trimise de client sunt ignorate complet.
* Modul de varsta NU vine de la client: se citeste din baza de date (users.age_category),
  la FIECARE mesaj pentru expeditor si la fiecare livrare pentru destinatari. Valoare lipsa /
  necunoscuta / eroare de DB => tratat ca sub 18 (fail-safe).
* Un destinatar primeste textul ORIGINAL doar daca expeditorul SI destinatarul sunt 18+. Intre doua conturi 16+ (16_17 /
  16_plus_declared / adult_18) se livreaza varianta "relaxata" (injuraturile nu se maschează; vezi chat_moderation.py);
  in orice alt caz (inclusiv orice autor sau spectator sub 16) primeste textul filtrat complet.
* AMENINTARILE reale cu moartea / vatamarea grava sunt refuzate la trimitere (threat_detector.py), pentru orice treapta.
* Mesajele NU se salveaza in baza de date. Ele traiesc doar in memoria procesului, intr-un
  buffer mic (ultimele ROOM_BUFFER mesaje ale camerei, sters cand camera ramane goala) folosit
  pentru istoricul de la intrare si pentru raportari. Singura persistenta: un RAPORT facut
  explicit de un jucator (db.reports, cu textul mesajului raportat).
* Mesajele nu ajung la/de la jucatori cu care exista o blocare (db.blocks, oricare directie).
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import unicodedata
import uuid
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Iterable, Optional

from astran_sandbox.chat_filter import CompiledRule, filter_text

from astran_sandbox import chat_moderation as CM
from astran_sandbox import contact_policy as CP
from astran_sandbox.ws_fanout import send_safely
log = logging.getLogger("astran.chat")
CP_LOG = logging.getLogger("astran.chat.age_scope")

MAX_CHAT_LEN = 200          # caractere (code points), dupa curatare
MAX_RAW_LEN = 1000          # mai mult de atat, nici nu mai procesam
ROOM_BUFFER = 60            # mesaje pastrate in memorie per camera
HISTORY_ON_JOIN = 30
MAX_CID_LEN = 40
REPORT_REASONS = ("harassment", "spam", "inappropriate", "other")

ADULT = "adult_18"

# caractere de control + zero-width + marcaje bidi (pot ascunde text / inversa afisarea)
_INVISIBLE = re.compile(
    "[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]"
)
_WS = re.compile(r"\s+")


def sanitize_message(raw: Any) -> tuple[Optional[str], Optional[str]]:
    """(text_curat, None) sau (None, cod_eroare). Nu trunchiaza: un mesaj prea lung e REFUZAT,
    ca utilizatorul sa stie ca nu a fost trimis intreg."""
    if not isinstance(raw, str):
        return None, "invalid"
    if len(raw) > MAX_RAW_LEN:
        return None, "too_long"
    text = unicodedata.normalize("NFC", raw)
    text = _WS.sub(" ", text)           # newline/tab -> spatiu (chatul e pe o singura linie)
    text = _INVISIBLE.sub("", text).strip()
    if not text:
        return None, "empty"
    if len(text) > MAX_CHAT_LEN:
        return None, "too_long"
    return text, None


class ChatLimiter:
    """Limitare de rata PER CONEXIUNE (stare in memorie, ca si limitarea mesajelor de stare din
    realtime.py). Ceasul e injectabil pentru teste."""

    def __init__(
        self,
        mono: Callable[[], float] = time.monotonic,
        burst: int = 4,
        window: float = 6.0,
        min_gap: float = 0.35,
        dup_window: float = 15.0,
        strikes_to_lock: int = 3,
        strike_window: float = 30.0,
        lock_secs: float = 20.0,
        reports_per_min: int = 3,
    ) -> None:
        self._mono = mono
        self.burst, self.window, self.min_gap = burst, window, min_gap
        self.dup_window = dup_window
        self.strikes_to_lock, self.strike_window, self.lock_secs = strikes_to_lock, strike_window, lock_secs
        self.reports_per_min = reports_per_min
        self._sent: deque = deque()
        self._recent: dict = {}
        self._strikes: deque = deque()
        self._locked_until = 0.0
        self._report_times: deque = deque()
        self.reported: set = set()

    def check_send(self, text: str) -> Optional[tuple[str, float]]:
        """None = permis (si inregistrat). Altfel (cod, retry_after_secunde)."""
        now = self._mono()
        if now < self._locked_until:
            return "rate_limited", self._locked_until - now
        while self._sent and now - self._sent[0] >= self.window:
            self._sent.popleft()
        key = text.casefold()
        seen = self._recent.get(key)
        if seen is not None and now - seen < self.dup_window:
            return "duplicate", self.dup_window - (now - seen)
        too_fast = bool(self._sent) and now - self._sent[-1] < self.min_gap
        if too_fast or len(self._sent) >= self.burst:
            while self._strikes and now - self._strikes[0] >= self.strike_window:
                self._strikes.popleft()
            self._strikes.append(now)
            if len(self._strikes) >= self.strikes_to_lock:
                self._locked_until = now + self.lock_secs
                self._strikes.clear()
                return "rate_limited", self.lock_secs
            retry = (self.window - (now - self._sent[0])) if len(self._sent) >= self.burst else self.min_gap
            return "rate_limited", max(retry, 0.1)
        self._sent.append(now)
        self._recent[key] = now
        if len(self._recent) > 32:
            for k in [k for k, t in self._recent.items() if now - t >= self.dup_window]:
                del self._recent[k]
        return None

    def check_report(self, message_id: str) -> Optional[str]:
        now = self._mono()
        while self._report_times and now - self._report_times[0] >= 60.0:
            self._report_times.popleft()
        if message_id in self.reported:
            return "duplicate"
        if len(self._report_times) >= self.reports_per_min:
            return "rate_limited"
        self._report_times.append(now)
        self.reported.add(message_id)
        if len(self.reported) > 200:
            self.reported.clear()
        return None


@dataclass
class ChatRecord:
    id: str
    ts: int                      # milisecunde epoch, pus de SERVER
    user_id: str
    username: str
    sender_adult: bool
    raw: Optional[str]           # textul original (doar in memoria procesului; vezi text_for)
    safe: str                    # textul filtrat
    sender_tier: Optional[str] = None   # treapta de contact a autorului (adult_18 | 16_17 | under_16), din DB
    relaxed: Optional[str] = None       # varianta FARA mascarea injuraturilor (doar pentru autori 16+; vezi chat_moderation)


def record_tier(rec: "ChatRecord") -> str:
    """Treapta autorului unui mesaj; mesajele fara `sender_tier` se deriva fail-closed din `sender_adult`."""
    return CP.tier_of(rec.sender_tier) or (CP.ADULT if rec.sender_adult else CP.TIER_UNDER_16)


def text_for(rec: ChatRecord, recipient_adult: bool, recipient_tier: Any = None) -> str:
    """UNICUL loc unde se decide ce text vede un destinatar.
    * adult -> adult: textul original (neschimbat);
    * 16+ -> 16+ (autor SI spectator in treptele 16_17 / 16_plus_declared / adult_18): varianta relaxata (inj. permise);
    * orice altceva (inclusiv orice autor/spectator sub 16, treapta necunoscuta, mesaje vechi fara varianta): `safe`."""
    if rec.sender_adult and recipient_adult and rec.raw is not None:
        return rec.raw
    if rec.relaxed is not None:
        return CM.pick_text(sender_tier=record_tier(rec), viewer_tier=recipient_tier, safe=rec.safe, relaxed=rec.relaxed)
    return rec.safe


UserState = Optional[dict]


class ChatDispatcher:
    """Orchestrarea chatului unei camere. `room` trebuie sa aiba: members (dict user_id->membru),
    chat_buffer (deque), instance_id, game_id. Un membru: user_id, username, ws (send_text),
    is_adult (valoarea de la conectare), chat_limiter."""

    def __init__(
        self,
        *,
        rules_provider: Callable[[], Awaitable[list[CompiledRule]]],
        user_state: Callable[[str], Awaitable[UserState]],
        recipient_ages: Callable[[list], Awaitable[dict]],
        blocked_with: Callable[[str, list], Awaitable[set]],
        report_sink: Callable[[dict], Awaitable[None]],
        publish: Optional[Callable[[str, dict], Awaitable[None]]] = None,
        clock: Callable[[], float] = time.time,
        threat_sink: Optional[Callable[[str, str, Any], Awaitable[Any]]] = None,
    ) -> None:
        # threat_sink(user_id, surface, verdict) -> Escalation: escaladare (avertisment/mute/revizuire); optional.
        self._threat_sink = threat_sink
        self._rules = rules_provider
        self._user_state = user_state
        self._recipient_ages = recipient_ages
        self._blocked_with = blocked_with
        self._report_sink = report_sink
        self.publish = publish
        self._clock = clock

    # ---------------------------------------------------------------- helpers
    @staticmethod
    async def _send(member: Any, payload: dict) -> None:
        # cu timeout: un client care nu citeste e deconectat (ws_fanout), nu blocheaza livrarea
        await send_safely(member.ws, json.dumps(payload, ensure_ascii=False))

    async def error(self, member: Any, code: str, cid: Optional[str] = None, retry_after: Optional[float] = None) -> None:
        payload: dict = {"t": "chat_error", "code": code}
        if cid:
            payload["cid"] = cid
        if retry_after is not None:
            payload["retry_ms"] = int(retry_after * 1000) + 1
        await self._send(member, payload)

    @staticmethod
    def _public(rec: ChatRecord, text: str, cid: Optional[str] = None) -> dict:
        out = {"t": "chat", "id": rec.id, "ts": rec.ts, "user_id": rec.user_id, "username": rec.username, "text": text}
        if cid:
            out["cid"] = cid
        return out

    async def _audience(self, members: list, author_id: str, author_adult: bool) -> tuple[set, dict]:
        """(id-uri blocate fata de autor, {user_id: e_adult}) pentru membrii dati. Ridica la eroare
        de DB - apelantul decide (nu livram nimic in loc sa livram gresit)."""
        others = [m.user_id for m in members if m.user_id != author_id]
        if not others:
            return set(), {}
        blocked = await self._blocked_with(author_id, others)
        # POLITICA ADULT<->MINOR: categoria FIECARUI destinatar se citeste ACUM din DB (nu cea de la conectare) -
        # o folosim si pentru ce text vede (raw/filtrat), si pentru DACA primeste mesajul (vezi `_may_receive`).
        ages = await self._recipient_ages(others)
        return set(blocked), ages

    @staticmethod
    def _may_receive(sender: Any, ages: dict, uid: str) -> bool:
        """Politica de contact (contact_policy: doar 18+ <-> sub 16 e interzis), aplicata PE SERVER inainte de orice
        livrare. `sender` = treapta expeditorului (sau bool legacy 'e adult'); `ages[uid]` = treapta destinatarului
        (sau bool legacy) / None sau lipsa (necunoscuta => NU primeste)."""
        recipient = CP.tier_of(ages.get(uid))
        sender_tier = CP.tier_of(sender)
        if recipient is None or sender_tier is None:
            return False
        return CP.chat_allowed(sender_tier, recipient)

    @staticmethod
    def _is_adult_flag(value: Any) -> bool:
        """Valoarea din `ages` (treapta sau bool legacy) = 18+? Doar pentru ce text vede destinatarul (raw/filtrat)."""
        return CP.tier_of(value) == CP.ADULT

    # ---------------------------------------------------------------- conectare
    async def on_join(self, room: Any, member: Any) -> None:
        try:
            me = (await self._recipient_ages([member.user_id])).get(member.user_id)   # categoria ACUM, din DB
        except Exception:  # noqa: BLE001 - fail closed
            log.warning("chat: categoria utilizatorului nu a putut fi citita", exc_info=True)
            me = None
        if CP.tier_of(me) is None:
            # varsta necunoscuta: nu presupunem nimic; fara chat (nici istoric, nici trimitere)
            await self._send(member, {"t": "chat_info", "mode": "restricted", "max_len": MAX_CHAT_LEN})
            await self._send(member, {"t": "chat_history", "messages": []})
            return
        await self._send(member, {"t": "chat_info", "mode": ADULT if self._is_adult_flag(me) else "under_18", "max_len": MAX_CHAT_LEN})
        recs = list(room.chat_buffer)[-HISTORY_ON_JOIN:]
        messages: list = []
        if recs:
            try:
                authors = sorted({r.user_id for r in recs if r.user_id != member.user_id})
                blocked = await self._blocked_with(member.user_id, authors) if authors else set()
            except Exception:  # noqa: BLE001
                log.warning("chat: istoricul nu a putut fi pregatit", exc_info=True)
                recs, blocked = [], set()
            adult = self._is_adult_flag(me)
            for r in recs:
                if r.user_id in blocked:
                    continue
                # istoricul vine DOAR de la autori compatibili (contact_policy; mesajul retine treapta autorului)
                if r.user_id != member.user_id and not self._may_receive(record_tier(r), {member.user_id: me}, member.user_id):
                    continue
                messages.append(self._public(r, text_for(r, adult, me)))
        await self._send(member, {"t": "chat_history", "messages": messages})

    # ---------------------------------------------------------------- mesaj
    async def handle_chat(self, room: Any, member: Any, msg: dict) -> None:
        cid = msg.get("cid")
        cid = cid if isinstance(cid, str) and 0 < len(cid) <= MAX_CID_LEN else None

        text, err = sanitize_message(msg.get("text"))
        if err or text is None:
            await self.error(member, err or "invalid", cid)
            return
        verdict = member.chat_limiter.check_send(text)
        if verdict is not None:
            await self.error(member, verdict[0], cid, verdict[1])
            return

        try:
            state = await self._user_state(member.user_id)
            compiled = await self._rules()
        except Exception:  # noqa: BLE001
            log.warning("chat: starea utilizatorului/regulile nu au putut fi citite", exc_info=True)
            state, compiled = None, None
        if not state or compiled is None:
            await self.error(member, "unavailable", cid)
            return
        muted_until = state.get("chat_muted_until")
        if isinstance(muted_until, (int, float)) and muted_until > self._clock():
            await self.error(member, "muted", cid, muted_until - self._clock())
            return

        sender_cat = CP.category_of(state.get("age_category"))   # DOAR din DB; necunoscuta => refuz (nu presupunem)
        if sender_cat is None:
            CP_LOG.warning("chat_denied code=%s", CP.CODE_AGE_UNKNOWN)
            await self.error(member, "age_restricted", cid)
            return
        sender_adult = CP.tier_of(sender_cat) == ADULT or sender_cat == ADULT
        sender_tier = CP.tier_of(state.get("contact_tier")) or (CP.ADULT if sender_adult else CP.TIER_UNDER_16)
        # AMENINTARI REALE: refuzate pe server INAINTE de orice stocare/livrare (indiferent de treapta expeditorului).
        try:
            verdict = CM.check_outgoing(text)
        except CM.ModerationUnavailable:
            await self.error(member, "unavailable", cid)
            return
        if verdict.blocked:
            await self._reject_threat(member, member.user_id, verdict, cid)
            return
        safe, relaxed = CM.build_variants(text, compiled, sender_tier)
        rec = ChatRecord(
            id=uuid.uuid4().hex[:16], ts=int(self._clock() * 1000), user_id=member.user_id,
            username=member.username, sender_adult=sender_adult, raw=text, safe=safe, sender_tier=sender_tier,
            relaxed=relaxed,
        )
        members = list(room.members.values())
        try:
            blocked, ages = await self._audience(members, rec.user_id, sender_adult)
        except Exception:  # noqa: BLE001
            log.warning("chat: audienta nu a putut fi determinata", exc_info=True)
            await self.error(member, "unavailable", cid)
            return

        room.chat_buffer.append(rec)
        await self._fan_out(members, rec, blocked, ages, echo_cid=cid)
        if self.publish is not None:
            # catre ALTE procese (Redis): raw doar daca expeditorul e adult - textul unui minor
            # nu paraseste procesul in forma nefiltrata.
            await self.publish(room.instance_id, {
                "t": "chat_x", "id": rec.id, "ts": rec.ts, "uid": rec.user_id, "un": rec.username,
                "adult": sender_adult, "tier": sender_tier, "raw": text if sender_adult else None, "safe": safe,
                "relaxed": relaxed,
            })

    async def _reject_threat(self, member: Any, user_id: str, verdict: Any, cid: Optional[str]) -> None:
        """Mesaj blocat ca amenintare: NIMIC nu se stocheaza/livreaza; expeditorul primeste un mesaj clar + nivelul de escaladare."""
        payload: dict = {"t": "chat_error", "code": CM.THREAT_BLOCKED_CODE, "message": CM.THREAT_BLOCKED_MESSAGE}
        if cid:
            payload["cid"] = cid
        if self._threat_sink is not None:
            try:
                esc = await self._threat_sink(user_id, "game_chat", verdict)
                payload["level"] = esc.level
                if esc.muted_until is not None:
                    payload["retry_ms"] = max(0, int((esc.muted_until.timestamp() - self._clock()) * 1000))
            except Exception:  # noqa: BLE001 - mesajul ramane refuzat chiar daca escaladarea esueaza
                log.warning("chat: escaladarea amenintarii a esuat", exc_info=True)
        await self._send(member, payload)

    async def _fan_out(self, members: list, rec: ChatRecord, blocked: set, ages: dict, echo_cid: Optional[str]) -> None:
        sends = []
        for m in members:
            if m.user_id == rec.user_id:
                # expeditorul isi vede propriul text, in varianta propriei trepte
                sends.append(self._send(m, self._public(rec, text_for(rec, bool(rec.sender_adult), record_tier(rec)), echo_cid)))
                continue
            if m.user_id in blocked or not self._may_receive(record_tier(rec), ages, m.user_id):
                continue
            sends.append(self._send(m, self._public(rec, text_for(rec, self._is_adult_flag(ages.get(m.user_id)), ages.get(m.user_id)))))
        if sends:
            await asyncio.gather(*sends)   # concurent: un destinatar lent nu-i intarzie pe ceilalti

    # ---------------------------------------------------------------- mesaj venit de la alt proces
    async def relay_remote(self, room: Any, payload: dict) -> None:
        try:
            rid, uid, un, safe = payload["id"], payload["uid"], payload["un"], payload["safe"]
            ts, adult, raw = payload["ts"], bool(payload.get("adult")), payload.get("raw")
        except (KeyError, TypeError):
            return
        if not (isinstance(rid, str) and isinstance(uid, str) and isinstance(un, str) and isinstance(safe, str)
                and isinstance(ts, int) and not isinstance(ts, bool)):
            return
        if raw is not None and not isinstance(raw, str):
            return
        relaxed = payload.get("relaxed")
        if relaxed is not None and (not isinstance(relaxed, str) or len(relaxed) > MAX_CHAT_LEN):
            return
        if len(safe) > MAX_CHAT_LEN or len(un) > 64 or len(rid) > 64 or (raw is not None and len(raw) > MAX_CHAT_LEN):
            return
        if any(r.id == rid for r in room.chat_buffer):
            return
        rec = ChatRecord(id=rid, ts=ts, user_id=uid, username=un, sender_adult=adult, raw=raw if adult else None,
                         safe=safe, sender_tier=CP.tier_of(payload.get("tier")) if not adult else CP.ADULT, relaxed=relaxed)
        members = list(room.members.values())
        try:
            blocked, ages = await self._audience(members, uid, adult)
        except Exception:  # noqa: BLE001
            log.warning("chat: livrarea mesajului remote a esuat (audienta)", exc_info=True)
            return
        room.chat_buffer.append(rec)
        sends = [self._send(m, self._public(rec, text_for(rec, self._is_adult_flag(ages.get(m.user_id)), ages.get(m.user_id))))
                 for m in members if m.user_id not in blocked and self._may_receive(record_tier(rec), ages, m.user_id)]
        if sends:
            await asyncio.gather(*sends)

    # ---------------------------------------------------------------- raportare
    async def handle_report(self, room: Any, member: Any, msg: dict) -> None:
        mid = msg.get("id")
        if not isinstance(mid, str) or not (0 < len(mid) <= 64):
            await self.error(member, "invalid")
            return
        reason = msg.get("reason")
        reason = reason if reason in REPORT_REASONS else "other"
        rec = next((r for r in room.chat_buffer if r.id == mid), None)
        if rec is None or rec.user_id == member.user_id:
            await self.error(member, "invalid")
            return
        verdict = member.chat_limiter.check_report(mid)
        if verdict == "duplicate":
            await self._send(member, {"t": "chat_report_ack", "id": mid})  # deja raportat: idempotent
            return
        if verdict is not None:
            await self.error(member, "rate_limited")
            return
        doc = {
            "report_id": "rep_" + uuid.uuid4().hex[:16],
            "reporter_id": member.user_id,
            "target_type": "message",
            "target_id": mid,
            "reason": reason,
            "details": None,
            "status": "open",
            "created_at": datetime.now(timezone.utc),
            # singurul loc unde un mesaj de chat e scris in baza de date: la cererea unui jucator
            "context": {
                "source": "game_chat", "game_id": getattr(room, "game_id", None), "instance_id": room.instance_id,
                "sender_id": rec.user_id, "sender_username": rec.username,
                "text": rec.raw if rec.raw is not None else rec.safe, "text_displayed_to_minors": rec.safe,
                "sent_at_ms": rec.ts,
            },
        }
        try:
            await self._report_sink(doc)
        except Exception:  # noqa: BLE001
            log.warning("chat: raportul nu a putut fi salvat", exc_info=True)
            member.chat_limiter.reported.discard(mid)
            await self.error(member, "unavailable")
            return
        await self._send(member, {"t": "chat_report_ack", "id": mid})