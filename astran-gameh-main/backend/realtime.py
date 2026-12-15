"""WebSocket live, pentru sincronizarea POZITIEI/ACTIUNILOR intre jucatorii aflati in
aceeasi instanta de joc (acelasi instance_id din game_instances/instance_players -
vezi server.py, /api/games/{id}/play). Asta e piesa care lipsea ca jucatorii sa se vada
miscandu-se/sarind unii pe altii in timp real, in loc sa joace fiecare izolat, ca pana acum.

============================================================================
PROTOCOL (JSON text, cat mai mic - fiecare camp conteaza pentru latenta)
============================================================================
Client -> server, trimis la interval scurt (vezi useRealtime.ts pe frontend, ~60-80ms,
sub bugetul de 100ms cerut - cea mai mare parte a bugetului e reteaua, nu procesarea):
    {"t": "state", "x": 1.2, "y": 0, "z": -3.4, "ry": 1.57, "anim": "jump"}

Server -> client:
    {"t": "roster", "players": [{"user_id":"u1","username":"ana","x":..,"y":..,"z":..,"ry":..,"anim":".."}, ...]}
        - trimis o singura data, imediat dupa conectare: starea curenta a tuturor celorlalti
          din camera, ca noul venit sa-i poata desena imediat (nu asteapta prima lor miscare).
    {"t": "join", "user_id": "u1", "username": "ana"}
        - un jucator nou a intrat in camera (fara stare inca - abia s-a conectat).
    {"t": "state", "user_id": "u1", "x":.., "y":.., "z":.., "ry":.., "anim":".."}
        - retransmis CATRE TOTI CEILALTI, imediat ce serverul primeste un "state" de la cineva.
          Nu exista buffering/tick pe server - e un relay direct, ca sa nu adauge intarziere
          in plus fata de reteaua insasi.
    {"t": "leave", "user_id": "u1"}
        - jucatorul s-a deconectat (inchis aplicatia, pierdut conexiunea, etc).

============================================================================
CE E REAL AICI SI CE NU
============================================================================
Functional, chiar acum: jucatorii conectati la ACEEASI instanta (instance_id) chiar se
vad reciproc in timp real - pozitie, rotatie, si ID-ul animatiei curente (un ID dintr-o lista
FIXA, vezi astran_sandbox/anim_policy.py: idle/walk/run/jump/fall/land). Camera (room) traieste in memoria procesului.

ANIMATII (securitate): `anim` NU mai e text liber. Serverul accepta doar ID-uri din allowlist (potrivire exacta, tip
`str`), respinge intreg evenimentul la orice alta valoare, limiteaza schimbarile de animatie / dimensiunea /
frecventa mesajelor, logheaza evenimentele respinse si inchide (cod 4429) conexiunile cu abuz sustinut.
Identitatea (user_id/username) vine DOAR din token/DB, niciodata din mesaj.

LIMITARE REALA #1 - scalare orizontala: REZOLVATA, dar OPTIONAL (vezi RedisBridge mai jos).
Daca variabila de mediu REDIS_URL e setata, fiecare proces de backend publica si asculta
mesajele camerelor printr-un canal Redis Pub/Sub ("astran:realtime:{instance_id}") - doi
jucatori din aceeasi instanta, pe procese/masini diferite, se vad reciproc la fel ca atunci
cand sunt pe acelasi proces. Fara REDIS_URL setat, hub-ul functioneaza EXACT ca inainte
(un singur proces, in memorie, zero dependinte noi) - nimic nu se strica daca nu-l configurezi.
Testat aici doar logica de rutare a mesajelor (cu un pub/sub fals, in memorie) - conectarea
la un Redis REAL, prin retea, nu s-a putut testa in acest mediu (fara acces la retea).

LIMITARE REALA #2 - fara autoritate de server (nu e inca pregatit pentru PvP cu mize):
pozitiile trimise de un client sunt retransmise ca atare, FARA validare - oricine conectat
poate trimite orice coordonate, inclusiv teleportare sau "a lovit pe altcineva" fara sa fie
adevarat. E suficient pentru joc cooperativ/social (te vezi cu altii, va jucati impreuna),
dar NU e suficient pentru PvP competitiv real - acolo serverul trebuie sa decida cine a
lovit pe cine, nu clientul care pretinde ca a lovit. Asta ramane un pas separat.

CHAT IN JOC (acelasi socket): mesajele "chat" / "chat_report" si raspunsurile "chat", "chat_history",
"chat_info", "chat_error", "chat_report_ack" - protocolul si garantiile de securitate sunt in
astran_sandbox/chat_core.py; filtrul pentru utilizatorii sub 18 ani in astran_sandbox/chat_filter.py.
Mesajele de chat NU trec prin broadcast()-ul de mai jos (fiecare destinatar poate primi un text
diferit, in functie de varsta si de blocari), ci prin hub.chat (ChatDispatcher).

LIMITARE REALA #3 - fara interpolare/predictie pe client inca: frontend-ul (useRealtime.ts)
primeste pozitiile brute si le aplica direct - la 60-80ms interval + jitter de retea, alti
jucatori pot parea usor sacadati pe o conexiune proasta. Pentru miscare perfect fluida ar
trebui interpolare intre ultimele doua pozitii primite - nu e inclusa in acest prim pas.
"""
from __future__ import annotations

from astran_sandbox import age_policy as _age_policy
from astran_sandbox import age_entitlement_service as _ent


def _chat_category(user):
    """Categoria folosita de chat-ul din joc: None (=> chat refuzat) daca contul nu are entitlement pentru mesagerie
    (varsta neverificata, acord parental fara scopul `messaging`, acord retras). Reevaluat la fiecare mesaj."""
    if not _ent.evaluate(user, _ent.F_DM).allowed:
        return None
    return _age_policy.effective_category(user)


def _chat_tier(user):
    """Treapta de contact folosita de chat-ul din joc (adult_18 | 16_17 | under_16 | None), cu aceeasi poarta de
    entitlement ca `_chat_category`. 18+ <-> sub 16 e singura pereche refuzata (contact_policy)."""
    if not _ent.evaluate(user, _ent.F_DM).allowed:
        return None
    return _age_policy.contact_tier(user)
from astran_sandbox import age_guard as _age_guard
from astran_sandbox import contact_policy as _cp
from astran_sandbox import anim_policy as _anim
import asyncio
import json
import logging
import os
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Optional

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

from astran_sandbox.ws_fanout import fan_out
from astran_sandbox.realtime_validation import clean_state_technical
from astran_sandbox.chat_core import ADULT, ROOM_BUFFER, ChatDispatcher, ChatLimiter
from astran_sandbox.chat_filter import shared_store

try:
    import redis.asyncio as redis_asyncio  # pachetul 'redis' (redis-py), nu Redis insusi
except Exception:  # noqa: BLE001 - optional: fara el, hub-ul merge identic, un singur proces
    redis_asyncio = None

log = logging.getLogger("astran.realtime")

# Identifica procesul CURENT (un id random la fiecare pornire) - folosit ca sa nu livram
# de doua ori acelasi mesaj local: cand publicam pe Redis, il primim si noi inapoi prin
# subscriptie (orice proces abonat primeste orice mesaj publicat, inclusiv al lui insusi);
# il ignoram pe cel cu origin == PROCESS_ID, pentru ca a fost deja livrat local, direct,
# de catre broadcast() - fara sa astepte un roundtrip prin Redis.
PROCESS_ID = uuid.uuid4().hex


class RedisBridge:
    """Pod cross-process prin Redis Pub/Sub - vezi LIMITAREA REALA #1 din docstring-ul
    fisierului. Activ doar daca REDIS_URL e setat; altfel RealtimeHub nu-l foloseste deloc."""

    def __init__(self, redis_url: str) -> None:
        self._redis_url = redis_url
        self._client = None
        self._pubsub = None
        self._subscribed: set[str] = set()
        self._listen_task: Optional[asyncio.Task] = None
        self.on_remote_message: Optional[Callable[[str, dict], Awaitable[None]]] = None

    def _channel(self, instance_id: str) -> str:
        return f"astran:realtime:{instance_id}"

    async def connect(self) -> None:
        if redis_asyncio is None:
            raise RuntimeError("pachetul 'redis' nu e instalat (vezi requirements.txt)")
        self._client = redis_asyncio.from_url(self._redis_url, decode_responses=True)
        await self._client.ping()
        self._pubsub = self._client.pubsub()
        # redis-py: listen() se opreste imediat daca nu exista niciun abonament; canalul permanent o tine in viata.
        await self._pubsub.subscribe(self._channel("_keepalive"))
        self._listen_task = asyncio.create_task(self._listen_loop())
        log.info("RedisBridge conectat (process_id=%s)", PROCESS_ID)

    async def ensure_subscribed(self, instance_id: str) -> None:
        if instance_id in self._subscribed:
            return
        self._subscribed.add(instance_id)
        await self._pubsub.subscribe(self._channel(instance_id))

    async def unsubscribe_if_unused(self, instance_id: str) -> None:
        if instance_id not in self._subscribed:
            return
        self._subscribed.discard(instance_id)
        try:
            await self._pubsub.unsubscribe(self._channel(instance_id))
        except Exception:  # noqa: BLE001
            pass

    async def publish(self, instance_id: str, payload: dict) -> None:
        if self._client is None:
            return
        msg = json.dumps({"origin": PROCESS_ID, "payload": payload})
        try:
            await self._client.publish(self._channel(instance_id), msg)
        except Exception:  # noqa: BLE001
            log.warning("Redis publish a esuat (instance_id=%s)", instance_id, exc_info=True)

    async def _listen_loop(self) -> None:
        # O eroare (retea, mesaj defect) nu trebuie sa opreasca definitiv receptia intre procese.
        while True:
            try:
                await self._consume()
            except Exception:  # noqa: BLE001 - CancelledError nu e prins, deci close() functioneaza
                log.warning("Redis listen intrerupt, reincerc", exc_info=True)
            await asyncio.sleep(1)

    async def _consume(self) -> None:
        assert self._pubsub is not None
        async for raw in self._pubsub.listen():
            if raw is None or raw.get("type") != "message":
                continue
            try:
                data = json.loads(raw["data"])
            except (json.JSONDecodeError, TypeError, KeyError):
                continue
            if data.get("origin") == PROCESS_ID:
                continue  # propriul nostru mesaj - deja livrat local de broadcast(), vezi mai sus
            channel = raw.get("channel") or ""
            instance_id = channel.rsplit(":", 1)[-1]
            payload = data.get("payload")
            if self.on_remote_message and isinstance(payload, dict):
                await self.on_remote_message(instance_id, payload)

    async def close(self) -> None:
        if self._listen_task is not None:
            self._listen_task.cancel()
        if self._pubsub is not None:
            try:
                await self._pubsub.close()
            except Exception:  # noqa: BLE001
                pass
        if self._client is not None:
            try:
                await self._client.close()
            except Exception:  # noqa: BLE001
                pass

# Un mesaj de stare e mic (cateva numere) - orice mult mai mare e fie o greseala de client,
# fie abuz; il ignoram silentios, nu deconectam toata camera pentru un singur mesaj gresit.
MAX_STATE_MSG_CHARS = 2000
# Plafon per CONEXIUNE (nu per camera) - o singura conexiune rau-intentionata sau cu bug
# (buclă fara throttle) nu poate innea restul camerei cu trafic.
STATE_RATE_LIMIT_PER_SEC = 30

SAFE_ANIMS = _anim.ANIM_IDS  # alias pastrat pentru compatibilitate; sursa unica de adevar: anim_policy.ANIMATIONS
STATE_FIELDS = ("x", "y", "z", "ry", "anim")
_remote_log_throttle = _anim.LogThrottle()  # loguri pentru stari respinse venite de la alte procese (Redis)


@dataclass
class _RoomMember:
    ws: WebSocket
    user_id: str
    username: str
    last_state: dict = field(default_factory=dict)
    appearance: Optional[dict] = None  # din DB, niciodata de la client
    msg_times: list = field(default_factory=list)  # timestamps recente (monotonic), pt rate-limit
    # CHAT: varsta la momentul conectarii (din DB, NU de la client) - doar o presupunere initiala;
    # chat_core o reverifica din DB la fiecare mesaj/livrare. chat_limiter: anti-spam per conexiune.
    is_adult: bool = False
    chat_limiter: Any = None
    # POLITICA ADULT<->MINOR: categoria exacta ("under_18" | "adult_18") din DB la conectare; None = necunoscuta
    # (nu presupunem nimic). `anim` nu mai e text liber, deci categoria nu mai decide livrarea animatiilor.
    age_category: Optional[str] = None


@dataclass
class _Room:
    members: dict = field(default_factory=dict)  # user_id -> _RoomMember
    instance_id: str = ""
    game_id: Optional[str] = None
    # ultimele mesaje de chat ale camerei - DOAR in memorie (nu se salveaza in DB); dispar cu camera
    chat_buffer: deque = field(default_factory=lambda: deque(maxlen=ROOM_BUFFER))


class RealtimeHub:
    """Camerele cu membri LOCALI (conectati la acest proces) traiesc aici, in memorie.
    Daca redis e setat (vezi connect_redis), hub-ul mai primeste si mesajele venite de la
    ALTE procese prin Redis, si le retransmite catre membrii lui locali - vezi relay_remote."""

    def __init__(self) -> None:
        self.rooms: dict[str, _Room] = {}
        self.redis: Optional[RedisBridge] = None
        self.chat: Optional[ChatDispatcher] = None  # setat in make_realtime_router
        # Mesageria privata (astran_sandbox/dm_routes.py) reutilizeaza canalul Redis, cu id "dm_<user_id>";
        # dm_relay(user_id, payload) e setat de acolo. Nu atinge chatul din joc / camerele.
        self.dm_relay: Optional[Callable[[str, dict], Awaitable[None]]] = None

    def room(self, instance_id: str) -> _Room:
        r = self.rooms.get(instance_id)
        if r is None:
            r = _Room(instance_id=instance_id)
            self.rooms[instance_id] = r
        return r

    async def drop_if_empty(self, instance_id: str) -> None:
        r = self.rooms.get(instance_id)
        if r is not None and not r.members:
            del self.rooms[instance_id]
            if self.redis is not None:
                await self.redis.unsubscribe_if_unused(instance_id)

    async def disconnect_user(self, user_id: str) -> None:
        """GDPR (stergere cont): inchide conexiunile live ale utilizatorului din ACEST proces (cod 4401 = token
        invalid). Conexiunile aflate pe alte procese se opresc la urmatoarea reconectare, cand
        resolve_user_from_token respinge contul."""
        for room in list(self.rooms.values()):
            m = room.members.get(user_id)
            if m is not None:
                try:
                    await m.ws.close(code=4401)
                except Exception:  # noqa: BLE001
                    pass

    async def connect_redis(self, redis_url: str) -> None:
        bridge = RedisBridge(redis_url)
        bridge.on_remote_message = self.relay_remote
        await bridge.connect()
        self.redis = bridge

    async def relay_remote(self, instance_id: str, payload: dict) -> None:
        """Un mesaj venit de la UN ALT proces (prin Redis) - il trimitem doar catre membrii
        NOSTRI locali ai acestei camere; NU il republicam (altfel ar circula la infinit intre
        procese)."""
        if instance_id.startswith("dm_"):  # instantele de joc sunt "inst_..."; "dm_<uid>" = mesagerie privata
            if self.dm_relay is not None and payload.get("t") == "dm_x":
                await self.dm_relay(instance_id[3:], payload)
            return
        r = self.rooms.get(instance_id)
        if r is None:
            return
        if payload.get("t") == "chat_x":
            # mesaj de chat de la alt proces: livrare per destinatar (varsta/blocari), nu relay brut
            if self.chat is not None:
                await self.chat.relay_remote(r, payload)
            return
        # `cat` (categoria expeditorului) e publicata inca de procesele curente doar pentru compatibilitate cu noduri
        # mai vechi in timpul unui deploy gradual; NU ajunge la clienti si nu mai decide nimic.
        payload = dict(payload)
        payload.pop("cat", None)
        if payload.get("t") == "state":
            # Nici starea venita de la alt proces nu e de incredere: se reconstruieste din campuri validate; un `anim`
            # in afara allowlist-ului (ex. nod nevalidat/compromis/versiune veche) se elimina inainte de livrare.
            clean, reasons = _anim.sanitize_relayed_state(payload)
            for why in reasons:
                _anim.note_reject(why)
            if reasons and _remote_log_throttle.allow(time.monotonic()):
                log.warning("remote state sanitized: reasons=%s instance_id=%s dropped_event=%s",
                            ",".join(reasons), instance_id, clean is None)
            if clean is None:
                return
            payload = clean
        await _fan_out_state(list(r.members.values()), payload)


async def _fan_out_state(members: list, payload: dict) -> None:
    """Livreaza `payload` tuturor membrilor. `anim` e un ID din allowlist (validat la intrare); ca plasa de siguranta,
    orice `anim` care NU e in allowlist se elimina aici, pentru TOTI destinatarii, indiferent de calea pe care a venit."""
    if "anim" in payload and _anim.check_anim_id(payload["anim"]) is not None:
        payload = {k: v for k, v in payload.items() if k != "anim"}
    await fan_out([m.ws for m in members], json.dumps(payload))


hub = RealtimeHub()


async def push_appearance(user_id: str, appearance: dict) -> None:
    """Trimite noul avatar tuturor din camerele in care e userul (inclusiv lui), si prin Redis."""
    for instance_id, room in list(hub.rooms.items()):
        member = room.members.get(user_id)
        if member is None:
            continue
        member.appearance = appearance
        payload = {"t": "appearance", "user_id": user_id, "appearance": appearance}
        await fan_out([m.ws for m in list(room.members.values())], json.dumps(payload))
        if hub.redis is not None:
            await hub.redis.publish(instance_id, {**payload, "cat": member.age_category})
try:
    from astran_sandbox import privacy as _privacy
    _privacy.register_disconnector(hub.disconnect_user)
except Exception:  # noqa: BLE001 - GDPR e optional pentru realtime; stergerea contului ramane valida fara el
    pass


def _clean_state(msg: dict) -> dict:
    """Pastreaza doar campurile cunoscute, de tipuri simple si FINITE (NaN/Infinity ar produce
    JSON invalid la ceilalti clienti). Fara limite de gameplay - vezi realtime_validation.py."""
    return clean_state_technical(msg)


def make_realtime_router(resolve_user_from_token: Callable[[str], Awaitable[Optional[dict]]], db) -> APIRouter:
    """resolve_user_from_token: aceeasi functie din server.py folosita si pentru HTTP (vezi
    get_current_user) - un WebSocket din React Native nu poate seta header-ul Authorization
    la handshake, deci aici token-ul vine ca query param (?token=...), dar e decodat cu
    EXACT aceleasi reguli (sesiune sau JWT), fara o cale de autentificare paralela/mai slaba."""
    router = APIRouter()

    # ---- CHAT: accesul la date, injectat in ChatDispatcher (logica e in astran_sandbox/chat_core.py)
    async def chat_user_state(uid: str) -> Optional[dict]:
        doc = await db.users.find_one({"user_id": uid}, {**_age_policy.ACCESS_PROJECTION, "chat_muted_until": 1})
        if doc is None:
            return None
        until = doc.get("chat_muted_until")
        epoch = None
        if isinstance(until, datetime):
            epoch = (until if until.tzinfo else until.replace(tzinfo=timezone.utc)).timestamp()
        # categoria EFECTIVA (sigiliu verificat; None pentru cont limitat/neverificat => refuz in chat)
        return {"age_category": _chat_category(doc), "contact_tier": _chat_tier(doc), "chat_muted_until": epoch}

    async def chat_recipient_ages(ids: list) -> dict:
        rows = await db.users.find({"user_id": {"$in": ids}}, _age_policy.ACCESS_PROJECTION).to_list(len(ids))
        # treapta de contact (adult_18 | 16_17 | under_16) sau None = necunoscuta/invalida (=> nu primeste, nu trimite)
        out: dict = {i: None for i in ids}
        for r in rows:
            out[r["user_id"]] = _cp.category_of(_age_policy.contact_tier(r))
        return out

    async def chat_blocked_with(uid: str, ids: list) -> set:
        rows = await db.blocks.find(
            {"$or": [
                {"blocker_id": uid, "blocked_id": {"$in": ids}},
                {"blocked_id": uid, "blocker_id": {"$in": ids}},
            ]},
            {"_id": 0, "blocker_id": 1, "blocked_id": 1},
        ).to_list(2 * len(ids) + 10)
        return {r["blocked_id"] if r["blocker_id"] == uid else r["blocker_id"] for r in rows}

    async def chat_report_sink(doc: dict) -> None:
        await db.reports.insert_one(doc)

    async def chat_publish(instance_id: str, payload: dict) -> None:
        if hub.redis is not None:
            await hub.redis.publish(instance_id, payload)

    store = shared_store(db)
    from astran_sandbox.threat_escalation import ThreatLedger
    chat = ChatDispatcher(
        threat_sink=ThreatLedger(db).record,
        rules_provider=store.get_compiled,
        user_state=chat_user_state,
        recipient_ages=chat_recipient_ages,
        blocked_with=chat_blocked_with,
        report_sink=chat_report_sink,
        publish=chat_publish,
    )
    hub.chat = chat

    async def is_member_of_instance(instance_id: str, game_id: str, user_id: str) -> bool:
        """Jucatorul trebuie sa fi intrat deja in instanta prin fluxul HTTP normal
        (/api/games/{id}/play) - acolo se verifica daca jocul e public/privat/plin/etc.
        WebSocket-ul NU duplica regulile alea, doar confirma ca userul chiar a trecut prin ele."""
        membership = await db.instance_players.find_one({"instance_id": instance_id, "user_id": user_id})
        if membership is None:
            return False
        if await db.games.find_one({"game_id": game_id, "deleted": True}, {"_id": 1}) is not None:
            return False  # jocul e in Cosul de gunoi: fara conexiuni in timp real
        inst = await db.game_instances.find_one({"instance_id": instance_id, "game_id": game_id})
        return inst is not None

    @router.websocket("/ws/games/{game_id}/instances/{instance_id}")
    async def ws_instance(websocket: WebSocket, game_id: str, instance_id: str, token: str = Query(...)):
        user = await resolve_user_from_token(token)
        if user is None:
            await websocket.close(code=4401)  # 4401/4403: coduri custom in spatiul aplicatiei (4000-4999, RFC 6455)
            return
        user_id = user["user_id"]
        username = user.get("username") or ""

        if _age_policy.evaluate_access(user).restricted:   # acord parental lipsa / varsta lipsa dupa termen
            await websocket.close(code=4403)
            return
        if not await is_member_of_instance(instance_id, game_id, user_id):
            await websocket.close(code=4403)
            return
        # VARSTA: accesul 18+ se reverifica si pe WebSocket (nu doar la /play): un cont retrogradat/neverificat
        # care mai avea o instanta deschisa nu poate ramane conectat la un joc 18+.
        _g = await db.games.find_one({"game_id": game_id}, {"_id": 0, "age_category": 1, "owner_id": 1, "game_id": 1})
        try:
            _age_guard.check_game_access(_g or {}, user)
        except _age_guard.AdultAccessDenied:
            await websocket.close(code=4403)
            return

        await websocket.accept()
        # Membrul se inregistreaza SINCRON (fara await intre hub.room() si inserare): altfel
        # drop_if_empty al altei conexiuni putea sterge camera din hub intre timp, iar noii
        # jucatori ar fi creat o a doua camera pentru aceeasi instanta (jucatori separati).
        room = hub.room(instance_id)
        room.game_id = game_id
        member = _RoomMember(
            ws=websocket, user_id=user_id, username=username,
            is_adult=_age_policy.effective_category(user) == ADULT,   # derivat din DB (sigiliu), nu de la client
            chat_limiter=ChatLimiter(),
            age_category=_cp.category_of(_chat_tier(user)),   # treapta; None = necunoscuta/limitat/fara scopul `messaging`
        )
        try:
            from astran_sandbox.avatar_routes import public_appearance   # import la folosire: nu leaga chat-ul de API
            member.appearance = await public_appearance(db, user_id)
        except Exception:  # noqa: BLE001 - jocul merge si fara; clientii folosesc corpul implicit
            log.warning("appearance load failed", exc_info=True)
        previous = room.members.get(user_id)
        room.members[user_id] = member
        if previous is not None:
            try:
                await previous.ws.close(code=4409)  # inlocuit de o conexiune noua a aceluiasi user
            except Exception:  # noqa: BLE001
                pass
        if hub.redis is not None:
            await hub.redis.ensure_subscribed(instance_id)

        async def broadcast(payload: dict, except_user_id: Optional[str] = None) -> None:
            # concurent + timeout per client (vezi ws_fanout): un client lent nu mai blocheaza camera
            await _fan_out_state([o for o in list(room.members.values()) if o.user_id != except_user_id], payload)
            # si catre membrii ACELEIASI instante, dar conectati la ALTE procese (daca Redis
            # e configurat) - fara asta, doi jucatori din aceeasi instanta, pe procese diferite,
            # nu s-ar vedea deloc (vezi LIMITAREA REALA #1 din docstring-ul fisierului).
            if hub.redis is not None:
                # `cat`: doar compatibilitate cu noduri mai vechi (vezi relay_remote)
                await hub.redis.publish(instance_id, {**payload, "cat": member.age_category})

        try:
            roster = []
            for m in room.members.values():
                if m.user_id == user_id:
                    continue
                # last_state contine doar campuri validate (anim = ID din allowlist), vezi validate_state_event
                roster.append({"user_id": m.user_id, "username": m.username, "appearance": m.appearance, **m.last_state})
            await websocket.send_text(json.dumps({"t": "roster", "players": roster}))
            await broadcast({"t": "join", "user_id": user_id, "username": username, "appearance": member.appearance}, except_user_id=user_id)
            await chat.on_join(room, member)

            anim_limiter = _anim.AnimRateLimiter()
            abuse = _anim.AbuseGuard()
            log_throttle = _anim.LogThrottle()

            def reject(reason: str, now: float, raw_len: int, sample: Any = None, *, counts: bool = True) -> bool:
                """Un eveniment respins: contor + log LIMITAT (fara date brute necurate). True => abuz sustinut, se inchide."""
                _anim.note_reject(reason)
                if log_throttle.allow(now):
                    log.warning(
                        "multiplayer event rejected: reason=%s user_id=%s instance_id=%s game_id=%s len=%d sample=%s suppressed=%d",
                        reason, user_id, instance_id, game_id, raw_len, _anim.safe_sample(sample), log_throttle.take_suppressed())
                return abuse.record(now) if counts else False

            close_code = None
            while True:
                raw = await websocket.receive_text()
                now = time.monotonic()
                if len(raw) > MAX_STATE_MSG_CHARS:
                    if raw.startswith('{"t":"chat"'):  # un mesaj de chat urias: spunem de ce nu a fost trimis
                        await chat.error(member, "too_long")
                    elif reject(_anim.R_OVERSIZE, now, len(raw), raw):
                        close_code = _anim.ABUSE_CLOSE_CODE
                        break
                    continue

                member.msg_times = [t for t in member.msg_times if now - t < 1.0]
                if len(member.msg_times) >= STATE_RATE_LIMIT_PER_SEC:
                    # ignoram mesajul (un burst scurt nu scoate jucatorul din joc), dar un flood sustinut inchide conexiunea
                    if reject(_anim.R_CONN_RATE, now, len(raw)):
                        close_code = _anim.ABUSE_CLOSE_CODE
                        break
                    continue
                member.msg_times.append(now)

                try:
                    msg = json.loads(raw)
                except (ValueError, TypeError, RecursionError):  # JSONDecodeError e subclasa a ValueError
                    if reject(_anim.R_BAD_JSON, now, len(raw), raw):
                        close_code = _anim.ABUSE_CLOSE_CODE
                        break
                    continue
                if not isinstance(msg, dict):
                    if reject(_anim.R_NOT_OBJECT, now, len(raw), type(msg).__name__):
                        close_code = _anim.ABUSE_CLOSE_CODE
                        break
                    continue
                kind = msg.get("t")
                if kind in ("chat", "chat_report"):
                    # Identitatea/varsta vin EXCLUSIV din `member` (verificat la handshake) si din DB;
                    # orice user_id/username/age trimis de client in `msg` e ignorat de ChatDispatcher.
                    try:
                        if kind == "chat":
                            await chat.handle_chat(room, member, msg)
                        else:
                            await chat.handle_report(room, member, msg)
                    except Exception:  # noqa: BLE001 - o eroare de chat nu trebuie sa scoata jucatorul din joc
                        log.exception("chat handler failed (user_id=%s instance_id=%s)", user_id, instance_id)
                    continue
                if kind != "state":
                    if reject(_anim.R_UNKNOWN_TYPE, now, len(raw), kind):
                        close_code = _anim.ABUSE_CLOSE_CODE
                        break
                    continue

                # ---- STATE: serverul e autoritatea. Schema stricta, allowlist pentru `anim`, permisiuni, rate limit.
                if len(raw) > _anim.MAX_STATE_RAW_CHARS:
                    if reject(_anim.R_STATE_TOO_LARGE, now, len(raw), raw):
                        close_code = _anim.ABUSE_CLOSE_CODE
                        break
                    continue
                verdict = _anim.validate_state_event(msg)
                if verdict.state is None:
                    if reject(verdict.reason, now, len(raw), msg.get("anim") if "anim" in msg else raw):
                        close_code = _anim.ABUSE_CLOSE_CODE
                        break
                    continue
                state = verdict.state
                if verdict.dropped:
                    reject(_anim.R_BAD_NUMBER, now, len(raw), ",".join(verdict.dropped), counts=False)

                if "anim" in state:
                    allowed = True
                    if _anim.scope_of(state["anim"]) != _anim.SCOPE_BASIC:
                        # animatie non-bazica: permisiunea se reconfirma din DB (ca la chat), nu din starea de la handshake
                        st_db = await chat_user_state(user_id)
                        allowed = _anim.can_trigger(state["anim"], social_allowed=bool(st_db and st_db.get("age_category") is not None))
                    if not allowed:
                        reject(_anim.R_ANIM_FORBIDDEN, now, len(raw), state["anim"], counts=False)
                        state.pop("anim")
                    elif not anim_limiter.allow(state["anim"], now):
                        reject(_anim.R_ANIM_RATE, now, len(raw), state["anim"], counts=False)
                        state.pop("anim")   # pozitia ramane valida; animatia ramane ultima acceptata
                if not state:
                    continue
                # contopim: o stare fara `anim` (animatie respinsa/limitata) nu sterge ultima animatie acceptata
                member.last_state = {**member.last_state, **state}
                await broadcast({"t": "state", "user_id": user_id, **state}, except_user_id=user_id)
            if close_code is not None:
                try:
                    await websocket.close(code=close_code)
                except Exception:  # noqa: BLE001
                    pass
        except WebSocketDisconnect:
            pass
        except Exception:  # noqa: BLE001
            log.exception("realtime websocket crashed (user_id=%s instance_id=%s)", user_id, instance_id)
        finally:
            # doar daca slotul inca ii apartine lui (nu a fost deja inlocuit mai sus de o
            # reconectare mai noua a aceluiasi user, caz in care el nu mai e "membrul curent")
            if room.members.get(user_id) is member:
                del room.members[user_id]
                await broadcast({"t": "leave", "user_id": user_id})
            await hub.drop_if_empty(instance_id)

    return router


async def maybe_connect_redis() -> None:
    """Apelat din server.py la pornirea serverului. Fara REDIS_URL in mediu, nu face nimic -
    hub-ul ramane exact ca inainte (un singur proces, in memorie)."""
    url = os.environ.get("REDIS_URL")
    if not url:
        log.info("REDIS_URL nesetat - multiplayer live ramane doar pe acest proces (fara sincronizare cross-process)")
        return
    try:
        await hub.connect_redis(url)
    except Exception:  # noqa: BLE001
        # URL-ul Redis contine parola: NU se scrie in loguri
        log.exception("Conectarea la Redis a esuat - continui FARA sincronizare cross-process")