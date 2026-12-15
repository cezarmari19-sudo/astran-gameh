"""Sistemul STRICT de animatii multiplayer (WebSocket-ul live din backend/realtime.py).

PROBLEMA REZOLVATA: campul `anim` din mesajul `state` era TEXT LIBER (<=32 de caractere), retransmis de
server catre ceilalti jucatori. Un client modificat putea trimite orice sir (inclusiv incercari de cod/expresii,
mesaje catre alti jucatori, valori ca "constructor"/"__proto__" care strica randarea pe client). Acum:

  * `anim` este un ID dintr-o lista permisa (ALLOWLIST) - nimic altceva nu trece de server;
  * potrivirea este EXACTA: fara trim, fara lower-case, fara coercitie (" jump", "JUMP", "jump\\n" => respins);
  * tipul trebuie sa fie exact `str` (int/float/bool/None/list/dict => respins, nu convertit);
  * un ID necunoscut / de tip gresit / prea lung RESPINGE intregul eveniment (nu se retransmite nimic din el);
  * permisiunea de a declansa animatia se verifica pe server (vezi `can_trigger`);
  * frecventa SCHIMBARILOR de animatie e limitata per conexiune (`AnimRateLimiter`);
  * abuzul sustinut duce la inchiderea conexiunii (`AbuseGuard`), iar respingerile se logheaza (`LogThrottle`).

Modulul foloseste DOAR biblioteca standard, ca sa poata fi testat fara FastAPI/WebSocket real.
Serverul e autoritatea finala: clientul nu poate schimba allowlist-ul, permisiunile sau limitele.
"""
from __future__ import annotations

import math
from collections import Counter, deque
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Optional

# ---------------------------------------------------------------------------------------------------
# 1) ALLOWLIST-UL DE ANIMATII
# ---------------------------------------------------------------------------------------------------
# `scope` decide CINE are voie sa declanseze animatia:
#   "basic"  - locomotie de baza (orice jucator conectat, deja validat la handshake: token, membru al instantei,
#              acces de varsta); acestea sunt singurele animatii pe care clientul le foloseste azi;
#   "social" - (rezervat pentru viitoare emote-uri) cere ca serverul sa reconfirme din DB ca contul are voie sa
#              comunice (aceeasi poarta ca la chat). Niciun ID "social" nu exista inca in allowlist.
# Un scope necunoscut => refuz (fail-closed).


@dataclass(frozen=True)
class AnimDef:
    id: str
    scope: str = "basic"


_DEFS = (
    AnimDef("idle"), AnimDef("walk"), AnimDef("run"),
    AnimDef("jump"), AnimDef("fall"), AnimDef("land"),
)
# MappingProxyType: registrul nu poate fi modificat din greseala la runtime (doar un deploy il schimba).
ANIMATIONS = MappingProxyType({d.id: d for d in _DEFS})
ANIM_IDS: tuple = tuple(ANIMATIONS)
MAX_ANIM_ID_LEN = max(len(i) for i in ANIM_IDS)

SCOPE_BASIC = "basic"
SCOPE_SOCIAL = "social"

# ---------------------------------------------------------------------------------------------------
# 2) LIMITE (toate aplicate pe server)
# ---------------------------------------------------------------------------------------------------
MAX_STATE_KEYS = 8                 # un `state` legitim are 6 chei (t,x,y,z,ry,anim); peste 8 = gunoi/abuz
MAX_STATE_RAW_CHARS = 512          # un `state` legitim are ~200 de caractere; plafonul general al socketului e 2000
SAFE_NUM = 1e9                     # aceeasi plasa anti-overflow ca in realtime_validation.py / runner.py
ANIM_MAX_CHANGES_PER_SEC = 8       # SCHIMBARI de animatie pe secunda, per conexiune (jump->fall->land->idle ~ 4/s)
ABUSE_LIMIT = 50                   # evenimente respinse / fereastra, dupa care conexiunea se inchide
ABUSE_WINDOW_S = 10.0
ABUSE_CLOSE_CODE = 4429            # cod custom (4000-4999, RFC 6455); clientul NU se reconecteaza automat la el
LOG_MAX_LINES = 5                  # linii de log per conexiune / fereastra (restul se numara, nu se scriu)
LOG_WINDOW_S = 10.0

# Coduri de respingere (stabile: apar in loguri, in contoare si in teste)
R_BAD_JSON = "bad_json"
R_NOT_OBJECT = "not_object"
R_UNKNOWN_TYPE = "unknown_type"
R_OVERSIZE = "oversize"
R_STATE_TOO_LARGE = "state_too_large"
R_TOO_MANY_KEYS = "too_many_keys"
R_EMPTY_STATE = "empty_state"
R_ANIM_TYPE = "anim_type"
R_ANIM_TOO_LONG = "anim_too_long"
R_ANIM_UNKNOWN = "anim_unknown"
R_ANIM_FORBIDDEN = "anim_forbidden"
R_ANIM_RATE = "anim_rate_limited"
R_BAD_NUMBER = "bad_number"
R_CONN_RATE = "rate_limited"
R_REMOTE_BAD_STATE = "remote_bad_state"

# Contor global pe motiv (pentru monitorizare si teste); nu contine date de la clienti, doar coduri.
REJECTS: Counter = Counter()


def note_reject(reason: str) -> None:
    REJECTS[reason] += 1


# ---------------------------------------------------------------------------------------------------
# 3) VALIDAREA
# ---------------------------------------------------------------------------------------------------
def check_anim_id(v: Any) -> Optional[str]:
    """None daca `v` e un ID valid din allowlist, altfel codul motivului. Potrivire EXACTA, fara normalizare."""
    if type(v) is not str:          # `is not`, nu isinstance: nici macar subclase de str, nici bool/int/None/list/dict
        return R_ANIM_TYPE
    if len(v) > MAX_ANIM_ID_LEN:    # verificat INAINTE de cautare: un sir urias nu e comparat/hash-uit inutil
        return R_ANIM_TOO_LONG
    if v not in ANIMATIONS:
        return R_ANIM_UNKNOWN
    return None


def is_valid_anim_id(v: Any) -> bool:
    return check_anim_id(v) is None


def finite_number(v: Any) -> Optional[float]:
    """Numar REAL, finit, in plasa anti-overflow; altfel None (bool, NaN, +-Infinity, str, int urias => None)."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    try:
        f = float(v)                # un int cu sute de cifre ridica OverflowError
    except (OverflowError, ValueError):
        return None
    if not math.isfinite(f) or abs(f) > SAFE_NUM:
        return None
    return f


@dataclass(frozen=True)
class StateVerdict:
    state: Optional[dict]          # None => EVENIMENTUL ESTE RESPINS integral (nu se retransmite nimic din el)
    reason: Optional[str]          # motivul respingerii (cand state e None)
    dropped: tuple = ()            # campuri numerice invalide ignorate (restul evenimentului e valid)


def validate_state_event(msg: dict) -> StateVerdict:
    """Validare de schema pentru un mesaj `state` primit de la un client (deja json-parsat, `msg` e dict).

    * `anim`, daca e prezent, TREBUIE sa fie un ID din allowlist; altfel se respinge TOT evenimentul.
    * x/y/z/ry: numere finite; o valoare invalida se ignora (nu respinge evenimentul) - comportamentul de dinainte.
    * Orice alta cheie e ignorata si NU ajunge niciodata la ceilalti jucatori (se copiaza doar campurile de mai sus).
    """
    if len(msg) > MAX_STATE_KEYS:
        return StateVerdict(None, R_TOO_MANY_KEYS)
    state: dict = {}
    dropped: list = []
    if "anim" in msg:
        why = check_anim_id(msg["anim"])
        if why is not None:
            return StateVerdict(None, why)
        state["anim"] = msg["anim"]
    for k in ("x", "y", "z", "ry"):
        if k not in msg:
            continue
        n = finite_number(msg[k])
        if n is None:
            dropped.append(k)
            continue
        state[k] = n
    if not state:
        return StateVerdict(None, R_EMPTY_STATE, tuple(dropped))
    return StateVerdict(state, None, tuple(dropped))


def sanitize_relayed_state(payload: dict) -> tuple:
    """Pentru mesaje `state` venite de la ALT proces (Redis): nu avem incredere nici in ele. Reconstruieste payload-ul
    doar din campuri validate. Un `anim` invalid se ELIMINA (pozitia ramane). Intoarce (payload | None, motive)."""
    uid = payload.get("user_id")
    if type(uid) is not str or not (0 < len(uid) <= 64):
        return None, (R_REMOTE_BAD_STATE,)
    out: dict = {"t": "state", "user_id": uid}
    reasons: list = []
    if "anim" in payload:
        why = check_anim_id(payload["anim"])
        if why is None:
            out["anim"] = payload["anim"]
        else:
            reasons.append(why)
    for k in ("x", "y", "z", "ry"):
        if k in payload:
            n = finite_number(payload[k])
            if n is None:
                reasons.append(R_BAD_NUMBER)
            else:
                out[k] = n
    return out, tuple(reasons)


# ---------------------------------------------------------------------------------------------------
# 4) PERMISIUNI
# ---------------------------------------------------------------------------------------------------
def scope_of(anim_id: str) -> Optional[str]:
    d = ANIMATIONS.get(anim_id)
    return d.scope if d is not None else None


def can_trigger(anim_id: str, *, social_allowed: bool) -> bool:
    """Are utilizatorul voie sa declanseze aceasta animatie? `social_allowed` il calculeaza SERVERUL din DB
    (niciodata din mesajul clientului). Fail-closed pentru ID/scope necunoscut."""
    scope = scope_of(anim_id)
    if scope == SCOPE_BASIC:
        return True
    if scope == SCOPE_SOCIAL:
        return bool(social_allowed)
    return False


# ---------------------------------------------------------------------------------------------------
# 5) LIMITATOARE (stare per conexiune, in memoria procesului; ceasul e injectat => testabil)
# ---------------------------------------------------------------------------------------------------
class AnimRateLimiter:
    """Limiteaza SCHIMBARILE de animatie (nu mesajele: repetarea aceleiasi animatii nu costa nimic). Cand limita e
    depasita, noua animatie NU se accepta: jucatorul ramane pentru ceilalti pe ultima animatie acceptata."""

    def __init__(self, max_changes: int = ANIM_MAX_CHANGES_PER_SEC, window: float = 1.0) -> None:
        self.max_changes, self.window = max_changes, window
        self.current: Optional[str] = None
        self._times: deque = deque()

    def allow(self, anim_id: str, now: float) -> bool:
        if anim_id == self.current:
            return True
        while self._times and now - self._times[0] >= self.window:
            self._times.popleft()
        if len(self._times) >= self.max_changes:
            return False
        self._times.append(now)
        self.current = anim_id
        return True


class AbuseGuard:
    """Numara evenimentele respinse (fereastra glisanta). `record` intoarce True cand pragul e depasit si conexiunea
    trebuie inchisa. Un client legitim nu trimite niciodata evenimente invalide, deci pragul nu il atinge."""

    def __init__(self, limit: int = ABUSE_LIMIT, window: float = ABUSE_WINDOW_S) -> None:
        self.limit, self.window = limit, window
        self._times: deque = deque()

    def record(self, now: float) -> bool:
        while self._times and now - self._times[0] >= self.window:
            self._times.popleft()
        self._times.append(now)
        return len(self._times) > self.limit


class LogThrottle:
    """Cel mult LOG_MAX_LINES linii de log per fereastra; un atacator nu poate umple logurile. `suppressed` = cate
    linii s-au omis (se scrie in urmatoarea linie permisa)."""

    def __init__(self, max_lines: int = LOG_MAX_LINES, window: float = LOG_WINDOW_S) -> None:
        self.max_lines, self.window = max_lines, window
        self._times: deque = deque()
        self.suppressed = 0

    def allow(self, now: float) -> bool:
        while self._times and now - self._times[0] >= self.window:
            self._times.popleft()
        if len(self._times) >= self.max_lines:
            self.suppressed += 1
            return False
        self._times.append(now)
        return True

    def take_suppressed(self) -> int:
        n, self.suppressed = self.suppressed, 0
        return n


def safe_sample(value: Any, limit: int = 40) -> str:
    """Reprezentare sigura pentru log: repr() escapeaza newline/caractere de control (fara injectie in log), truncata."""
    try:
        s = repr(value)
    except Exception:  # noqa: BLE001
        s = "<unrepresentable>"
    return s if len(s) <= limit else s[:limit] + "...(+%d)" % (len(s) - limit)
