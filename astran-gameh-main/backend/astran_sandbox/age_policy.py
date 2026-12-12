"""Politica de varsta: data nasterii, benzi de varsta, acces 18+ (doar stdlib + `cryptography`).

PRINCIPII (toate aplicate pe SERVER; clientul nu este o sursa de adevar):
  * Clientul trimite DOAR `date_of_birth` (ISO 8601, YYYY-MM-DD). Categoria NU se trimite si NU se accepta de la client.
  * Benzile: `under_16` | `16_17` | `18_plus`. Pragul de 16 ani (GDPR art. 8, optiunea Romaniei) e doar pragul de
    CONSIMTAMANT pentru datele personale; pragul de 18 ani (continut/functii pentru adulti) e distinct si NU se
    obtine din data nasterii declarata: cere age assurance (vezi age_assurance.py).
  * `users.age_category` ramane pentru compatibilitate (chat, DM, realtime, jocuri il citesc direct din DB) dar
    e DERIVAT: ia valoarea "adult_18" DOAR cand `users.age_assurance.status == "verified"` (scris exclusiv de
    age_service.apply_assurance_result). Orice alta stare = "under_18" (fail-closed).
  * Data nasterii se pastreaza criptat (Fernet) in `users.dob_enc`; in loguri/audit nu apare niciodata.
  * GRUPURILE 16+ si 16- (nu si 18+): varsta DECLARATA (salvata si verificata pe server, nu venita din client) e suficienta.
    Nu mai exista dependenta de un provider extern pentru a intra in aceste grupuri (vezi `ELIG_DECLARED`,
    `declared_age_groups_enabled`). Providerul ramane obligatoriu pentru continut/functii 18+, bani reali si transferuri.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

log = logging.getLogger("astran.age")

# GDPR art. 8(1): 16 ani implicit; Romania a ramas la 16 (Legea 190/2018 nu coboara pragul).
DIGITAL_CONSENT_AGE = 16
ADULT_AGE = 18
MAX_PLAUSIBLE_AGE = 120

BAND_UNDER_16 = "under_16"
BAND_16_17 = "16_17"
BAND_ADULT = "18_plus"
BANDS = (BAND_UNDER_16, BAND_16_17, BAND_ADULT)

CAT_MINOR = "under_18"
CAT_ADULT = "adult_18"

# Stari ale contului din perspectiva varstei/consimtamantului parental
ACCOUNT_ACTIVE = "ACTIVE"
ACCOUNT_AGE_INFO_REQUIRED = "AGE_INFO_REQUIRED"
ACCOUNT_PARENTAL_BLOCKED = "PARENTAL_CONSENT_REQUIRED"

PARENTAL_PENDING = "PENDING_PARENTAL_CONSENT"
PARENTAL_APPROVED = "PARENTAL_CONSENT_APPROVED"
PARENTAL_REJECTED = "PARENTAL_CONSENT_REJECTED"
PARENTAL_WITHDRAWN = "PARENTAL_CONSENT_WITHDRAWN"
PARENTAL_VERIFICATION_REQUIRED = "PARENTAL_VERIFICATION_REQUIRED"
PARENTAL_STATES = (PARENTAL_PENDING, PARENTAL_APPROVED, PARENTAL_REJECTED, PARENTAL_WITHDRAWN,
                   PARENTAL_VERIFICATION_REQUIRED)

# Pragurile pe care un provider de age assurance le poate ATESTA (nu se deduc niciodata din data declarata):
#   16 = eligibil pentru consimtamant digital propriu (GDPR art. 8); 18 = adult (functii 18+; implica si 16).
ASSURANCE_THRESHOLDS = (DIGITAL_CONSENT_AGE, ADULT_AGE)

# Eligibilitatea pentru consimtamant digital este SEPARATA de categoria minor/adult:
ELIG_VERIFIED = "verified"        # provider extern a atestat pragul (>=16) - semnat si sigilat
ELIG_PARENTAL = "parental"        # acord parental APROBAT (dupa verificarea parintelui)
ELIG_DECLARED = "declared"        # data declarata (salvata pe server) e suficienta DOAR pentru grupurile 16+ / 16- (nu pentru 18+, nu pentru bani)
ELIG_UNVERIFIED = "unverified"    # doar data declarata, iar modul "declared groups" e oprit sau acordul parental a fost refuzat => NU e dovada

ACCOUNT_AGE_VERIFICATION_REQUIRED = "AGE_VERIFICATION_REQUIRED"

ASSURANCE_NONE = "none"
ASSURANCE_PENDING = "pending"
ASSURANCE_VERIFIED = "verified"
ASSURANCE_FAILED = "failed"

# O pornire de verificare ramane "in asteptare" doar cat sesiunea ei mai poate fi finalizata (age_service.ASSURANCE_SESSION_TTL
# foloseste aceeasi valoare). Dupa aceea starea efectiva e "none": altfel o verificare abandonata ar ramane "pending" la nesfarsit.
ASSURANCE_PENDING_TTL = timedelta(minutes=30)


class AgeError(Exception):
    """Eroare de validare a varstei/datei nasterii; `code` e stabil (folosit de client pentru mesaje)."""

    def __init__(self, code: str, status: int = 422, message: Optional[str] = None, **extra: Any):
        self.code, self.status, self.extra = code, status, extra
        self.message = message or code
        super().__init__(self.message)

    def detail(self) -> dict:
        return {"code": self.code, "message": self.message, **self.extra}


_MESSAGES = {
    "date_of_birth_required": "Data nasterii este obligatorie (format AAAA-LL-ZZ).",
    "date_of_birth_invalid_format": "Data nasterii trebuie sa fie in format ISO 8601: AAAA-LL-ZZ.",
    "date_of_birth_impossible": "Data nasterii nu exista in calendar.",
    "date_of_birth_in_future": "Data nasterii nu poate fi in viitor.",
    "date_of_birth_implausible": "Data nasterii nu este plauzibila.",
}

_ISO_DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")


def _today() -> date:
    return datetime.now(timezone.utc).date()


def _now_dt() -> datetime:
    return datetime.now(timezone.utc)


def parse_dob(raw: Any, today: Optional[date] = None) -> date:
    """Valideaza STRICT data nasterii. Singura forma acceptata: sir 'AAAA-LL-ZZ'. Respinge viitorul,
    datele inexistente (30 februarie), tipurile non-sir si varstele > 120 de ani."""
    today = today or _today()
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        raise AgeError("date_of_birth_required", 422, _MESSAGES["date_of_birth_required"])
    if not isinstance(raw, str) or not _ISO_DATE.fullmatch(raw):
        raise AgeError("date_of_birth_invalid_format", 422, _MESSAGES["date_of_birth_invalid_format"])
    y, m, d = int(raw[0:4]), int(raw[5:7]), int(raw[8:10])
    try:
        dob = date(y, m, d)
    except ValueError:
        raise AgeError("date_of_birth_impossible", 422, _MESSAGES["date_of_birth_impossible"])
    if dob > today:
        raise AgeError("date_of_birth_in_future", 422, _MESSAGES["date_of_birth_in_future"])
    if compute_age(dob, today) > MAX_PLAUSIBLE_AGE:
        raise AgeError("date_of_birth_implausible", 422, _MESSAGES["date_of_birth_implausible"])
    return dob


def compute_age(dob: date, today: Optional[date] = None) -> int:
    """Varsta in ani impliniti. Cel nascut pe 29 februarie implineste anul pe 1 martie in anii nebisecti
    (comparatia pe (luna, zi) face asta natural). Ziua curenta e cea UTC."""
    today = today or _today()
    return today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))


def band_for_age(age: int) -> str:
    if age < DIGITAL_CONSENT_AGE:
        return BAND_UNDER_16
    if age < ADULT_AGE:
        return BAND_16_17
    return BAND_ADULT


@dataclass(frozen=True)
class AgeResult:
    dob: date
    age: int
    band: str


def evaluate_dob(raw: Any, today: Optional[date] = None) -> AgeResult:
    today = today or _today()
    dob = parse_dob(raw, today)
    age = compute_age(dob, today)
    return AgeResult(dob=dob, age=age, band=band_for_age(age))


# ----------------------------------------------------------------------------- criptare DOB + pseudonime
def _root_secret() -> bytes:
    k = os.environ.get("AGE_DATA_KEY")
    if k:
        return k.encode()
    # fallback: derivat din JWT_SECRET (deja obligatoriu in productie). Recomandat: AGE_DATA_KEY separat;
    # rotirea JWT_SECRET fara AGE_DATA_KEY face datele de nastere nedecriptabile (=> fail-closed, cont "fara varsta").
    return ("astran-age-fallback|" + os.environ.get("JWT_SECRET", "astran-dev-secret-change-in-prod")).encode()


def _derive(label: str) -> bytes:
    return hmac.new(_root_secret(), b"astran-age|" + label.encode(), hashlib.sha256).digest()


def _fernet():
    from cryptography.fernet import Fernet
    return Fernet(base64.urlsafe_b64encode(_derive("dob-encryption")))


def encrypt_dob(dob: date) -> str:
    return "v1:" + _fernet().encrypt(dob.isoformat().encode()).decode()


def decrypt_dob(blob: Any) -> Optional[date]:
    """None daca lipseste sau nu poate fi decriptata (cheie schimbata/corupt) => tratat ca "varsta necunoscuta"."""
    if not isinstance(blob, str) or not blob.startswith("v1:"):
        return None
    try:
        return date.fromisoformat(_fernet().decrypt(blob[3:].encode()).decode())
    except Exception:  # noqa: BLE001
        log.warning("dob_enc could not be decrypted (key changed or data corrupt)")
        return None


def seal(text: str) -> str:
    """Criptare simetrica pentru date personale minime pastrate doar cat e necesar (ex. emailul parintelui)."""
    return "v1:" + _fernet().encrypt(text.encode()).decode()


def unseal(blob: Any) -> Optional[str]:
    if not isinstance(blob, str) or not blob.startswith("v1:"):
        return None
    try:
        return _fernet().decrypt(blob[3:].encode()).decode()
    except Exception:  # noqa: BLE001
        return None


def token_hash(raw: str) -> str:
    """Hash cu cheie al unui token (parental / sesiune de verificare). Tokenul brut nu se stocheaza niciodata."""
    return hmac.new(_derive("token-hash"), raw.encode(), hashlib.sha256).hexdigest()


def pseudonym(value: str, purpose: str = "audit") -> str:
    """Identificator stabil, ne-reversibil, pentru jurnale (nu se pun user_id / email in clar in audit)."""
    return hmac.new(_derive("pseudonym|" + purpose), value.encode(), hashlib.sha256).hexdigest()[:32]


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def email_fingerprint(email: str) -> str:
    return pseudonym(normalize_email(email), "email")


# ----------------------------------------------------------------------------- sigiliul atestarii de varsta
# `users.age_assurance` si `users.age_category` sunt campuri obisnuite in Mongo: cine are drept de scriere in DB (sau un
# bug de injectie) le-ar putea seta direct. Atestarea e deci SIGILATA cu HMAC (cheie din AGE_DATA_KEY/JWT_SECRET), legata
# de user_id + stare + prag. Fara sigiliu valid, atestarea NU conteaza (=> minor, fail-closed).
def _seal_input(user_id: str, status: str, threshold: Any) -> bytes:
    return f"{user_id}|{status}|{threshold}".encode()


def assurance_seal(user_id: str, status: str, threshold: Any) -> str:
    return hmac.new(_derive("assurance-seal"), _seal_input(user_id, status, threshold), hashlib.sha256).hexdigest()


def sealed_assurance(user_id: str, *, threshold: int, provider: str, method: str, verified_at: Any, ref: str) -> dict:
    """SINGURUL constructor al unei atestari `verified` (apelat doar de age_service.apply_assurance_result si de seed-ul
    de operator). Orice `verified` scris altfel in DB nu are sigiliu valid si e ignorat."""
    if threshold not in ASSURANCE_THRESHOLDS:
        raise ValueError("threshold")
    return {"status": ASSURANCE_VERIFIED, "provider": provider, "method": method, "threshold": threshold,
            "verified_at": verified_at, "ref": ref, "seal": assurance_seal(user_id, ASSURANCE_VERIFIED, threshold)}


def verified_threshold(user: Optional[dict]) -> Optional[int]:
    """Pragul atestat (16 sau 18) DOAR daca atestarea e `verified` si sigiliul e valid pentru ACEST user_id."""
    u = user or {}
    a = u.get("age_assurance") if isinstance(u.get("age_assurance"), dict) else {}
    thr, seal, uid = a.get("threshold"), a.get("seal"), u.get("user_id")
    if a.get("status") != ASSURANCE_VERIFIED or thr not in ASSURANCE_THRESHOLDS or isinstance(thr, bool):
        return None
    if not (isinstance(seal, str) and isinstance(uid, str) and uid):
        return None
    return thr if hmac.compare_digest(seal, assurance_seal(uid, ASSURANCE_VERIFIED, thr)) else None


# ----------------------------------------------------------------------------- evaluarea contului
def effective_assurance_status(assurance: Optional[dict]) -> str:
    """Starea EFECTIVA a atestarii. `pending` expira odata cu sesiunea de verificare; `pending` fara `started_at` valid
    (lipsa, tip gresit, in viitor) e tratat ca `none` (fail-closed: nu blocheaza si nu acorda nimic). Nu schimba niciodata
    `verified` - aceasta ramane decisa exclusiv de `verified_threshold` (sigiliu)."""
    a = assurance if isinstance(assurance, dict) else {}
    status = a.get("status") or ASSURANCE_NONE
    if status != ASSURANCE_PENDING:
        return status
    started = a.get("started_at")
    if not isinstance(started, datetime):
        return ASSURANCE_NONE
    if started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)
    elapsed = _now_dt() - started
    if elapsed > ASSURANCE_PENDING_TTL or elapsed < -timedelta(minutes=5):
        return ASSURANCE_NONE
    return ASSURANCE_PENDING


@dataclass(frozen=True)
class AccessInfo:
    band: Optional[str]                 # banda DECLARATA din DOB (None = necunoscuta). NU e dovada de varsta.
    age_category: str                   # valoarea EFECTIVA pentru codul legacy: "adult_18" doar cu age assurance sigilat
    adult_content_allowed: bool
    account_state: str                  # ACTIVE | AGE_INFO_REQUIRED | PARENTAL_CONSENT_REQUIRED | AGE_VERIFICATION_REQUIRED
    restricted: bool                    # True => doar rutele de varsta/parental/privacy raman accesibile (blocare totala)
    needs_age_info: bool
    parental_state: Optional[str]
    assurance_status: str
    next_action: Optional[str]          # enter_date_of_birth | parent_email | await_parent | verify_age_16 | verify_age_18 | confirm_own_consent | None
    # --- eligibilitate pentru consimtamant digital (separata de minor/adult) ---
    consent_eligibility: str = ELIG_UNVERIFIED
    limited: bool = False               # True => functiile care cer consimtamant/verificare sunt blocate; restul raman
    verified_threshold: Optional[int] = None
    parental_option: bool = False       # utilizatorul poate alege acordul parental ca alternativa la verificarea varstei

    @property
    def consent_features_allowed(self) -> bool:
        """Consimtamant LEGAL real (atestare de provider sau acord parental): pentru acordarea scopurilor optionale
        (marketing etc.). Varsta doar declarata NU il da - de aceea `ELIG_DECLARED` nu apare aici."""
        return (not self.restricted) and (not self.limited) and self.band is not None \
            and self.consent_eligibility in (ELIG_VERIFIED, ELIG_PARENTAL)

    @property
    def group_features_allowed(self) -> bool:
        """Functiile grupurilor de varsta 16+ / 16- (prieteni, mesaje, grupuri, ...). Include varsta DECLARATA (`ELIG_DECLARED`),
        care nu cere provider extern. Ce functii anume sunt permise decide `age_entitlement_service`."""
        return (not self.restricted) and (not self.limited) and self.band is not None \
            and self.consent_eligibility in (ELIG_VERIFIED, ELIG_PARENTAL, ELIG_DECLARED)

    def public(self) -> dict:
        return {
            "age_band": self.band, "age_category": self.age_category,
            "adult_content_allowed": self.adult_content_allowed, "account_state": self.account_state,
            "restricted": self.restricted, "limited": self.limited, "needs_age_info": self.needs_age_info,
            "parental_state": self.parental_state, "age_assurance": self.assurance_status,
            "next_action": self.next_action, "consent_eligibility": self.consent_eligibility,
            "consent_features_allowed": self.consent_features_allowed, "parental_option": self.parental_option,
            "group_features_allowed": self.group_features_allowed,
        }


def _env_flag(name: str, default: bool) -> bool:
    v = os.environ.get(name)
    if v is None:
        return default
    return v.strip().lower() in ("1", "true", "yes", "on")


def block_under16_until_parental() -> bool:
    """Implicit ON: un cont sub 16 ani nu foloseste serviciul pana la aprobarea parentala. Motiv: capacitatea de
    exercitiu (C. civ. art. 38-41) e un temei SEPARAT de art. 8 GDPR; temeiul exact se valideaza juridic."""
    return _env_flag("ASTRAN_UNDER16_BLOCK_UNTIL_PARENTAL", True)


def declared_age_groups_enabled() -> bool:
    """Implicit ON: pentru grupurile 16+ si 16- varsta DECLARATA (DOB criptat pe server) e suficienta; nu se cere provider extern
    (K-ID etc.). `ASTRAN_DECLARED_AGE_GROUPS=0` readuce comportamentul vechi (dovada de varsta / acord parental pentru orice functie
    sociala). Nu influenteaza NICIODATA accesul 18+ (`can_access_adult_content`), bani reali, transferuri sau monetizare."""
    return _env_flag("ASTRAN_DECLARED_AGE_GROUPS", True)


def _age_info_deadline() -> Optional[date]:
    raw = os.environ.get("ASTRAN_AGE_INFO_DEADLINE", "").strip()
    try:
        return date.fromisoformat(raw) if raw else None
    except ValueError:
        return None


def evaluate_access(user: Optional[dict], today: Optional[date] = None) -> AccessInfo:
    """Starea de acces a unui cont, calculata DIN NOU la fiecare cerere (fara incredere in campuri din client).
    Pozitiv, fail-closed: orice lipsa/ambiguitate => fara acces 18+ si fara functii care cer consimtamant.

    REGULA CENTRALA: data nasterii DECLARATA nu dovedeste varsta. Banda din DOB spune doar ce flux se aplica:
      * sub 16 declarat      -> blocare totala pana la acord parental APROBAT (verificat extern);
      * 16-17 / 18+ declarat -> eligibil pentru consimtamant digital DOAR dupa (a) atestare semnata de provider (prag >=16)
                                sau (b) acord parental APROBAT (doar pentru 16-17). Pana atunci contul e LIMITAT: functiile
                                care cer consimtamant (social, UGC, plati) sunt blocate pe backend; restul raman.
    """
    today = today or _today()
    u = user or {}
    assurance = u.get("age_assurance") if isinstance(u.get("age_assurance"), dict) else {}
    a_status = effective_assurance_status(assurance)
    dob = decrypt_dob(u.get("dob_enc"))
    band: Optional[str] = band_for_age(compute_age(dob, today)) if dob else None
    vthr = verified_threshold(u)            # None daca nu e verificat SAU sigiliul lipseste/e invalid

    # Un prag-18 confirmat de provider fara DOB (metoda "doar prag") ridica banda la 18_plus; cu DOB, DOB-ul
    # trebuie sa fie compatibil (DOB de 15 ani + "verificat" = conflict => atestarea nu se ia in calcul).
    if band is None and vthr == ADULT_AGE:
        band = BAND_ADULT
    if vthr is not None and band == BAND_UNDER_16:
        vthr = None
    if vthr == ADULT_AGE and band == BAND_16_17:
        vthr = None
    adult_ok = bool(vthr == ADULT_AGE and band == BAND_ADULT)

    parental = u.get("parental") if isinstance(u.get("parental"), dict) else {}
    p_state = parental.get("state")
    self_consent = bool(parental.get("self_consent_at"))
    parental_ok = p_state == PARENTAL_APPROVED and band in (BAND_UNDER_16, BAND_16_17)

    # eligibilitate pentru consimtamant digital / grupuri de varsta
    # Un refuz / o retragere EXPLICITA a parintelui pentru un cont sub 16 are prioritate fata de varsta declarata: nu se ocoleste
    # prin varsta declarata (protectia minorilor ramane).
    parent_refused_under16 = band == BAND_UNDER_16 and p_state in (PARENTAL_REJECTED, PARENTAL_WITHDRAWN)
    declared_ok = band is not None and declared_age_groups_enabled() and not parent_refused_under16
    if vthr is not None and band is not None:
        elig = ELIG_VERIFIED
    elif parental_ok:
        elig = ELIG_PARENTAL
    elif declared_ok:
        elig = ELIG_DECLARED
    else:
        elig = ELIG_UNVERIFIED

    state, restricted, limited, needs_info, nxt = ACCOUNT_ACTIVE, False, False, False, None
    parental_option = False
    if band is None:
        needs_info, nxt, limited = True, "enter_date_of_birth", True
        dl = _age_info_deadline()
        if dl is not None and today > dl:
            state, restricted = ACCOUNT_AGE_INFO_REQUIRED, True
    elif band == BAND_UNDER_16:
        if elig == ELIG_DECLARED:
            # grupul 16-: varsta declarata (salvata pe server) e suficienta; contul NU e blocat si NU asteapta un provider.
            # Functiile cu risc (bani reali, transfer, monetizare, 18+) raman refuzate de age_entitlement_service.
            parental_option = True        # acordul parental ramane optional (deblocheaza, cu scop separat, functii suplimentare)
        elif elig != ELIG_PARENTAL:
            limited = True
            if block_under16_until_parental():
                state, restricted = ACCOUNT_PARENTAL_BLOCKED, True
            nxt = "parent_email" if p_state in (None, PARENTAL_REJECTED, PARENTAL_WITHDRAWN) else "await_parent"
    elif elig == ELIG_UNVERIFIED:
        # 16+ DECLARAT, dar neverificat: un copil poate minti "17 ani". NU primeste functiile care cer consimtamant.
        limited, state = True, ACCOUNT_AGE_VERIFICATION_REQUIRED
        if band == BAND_16_17:
            parental_option = True
            nxt = "await_parent" if p_state in (PARENTAL_PENDING, PARENTAL_VERIFICATION_REQUIRED) else "verify_age_16"
        else:
            nxt = "verify_age_18"
    else:
        # eligibil. Daca exista o stare parentala neaprobata (a implinit 16 ani / acord retras) si atestarea a venit
        # de la provider, utilizatorul trebuie sa confirme singur (art. 8) - doar cu eligibilitate VERIFICATA.
        if elig == ELIG_VERIFIED and p_state in (PARENTAL_PENDING, PARENTAL_REJECTED, PARENTAL_WITHDRAWN,
                                                 PARENTAL_VERIFICATION_REQUIRED) and not self_consent:
            state, restricted, nxt = ACCOUNT_PARENTAL_BLOCKED, True, "confirm_own_consent"
    return AccessInfo(
        band=band, age_category=CAT_ADULT if adult_ok else CAT_MINOR, adult_content_allowed=adult_ok and not restricted,
        account_state=state, restricted=restricted, needs_age_info=needs_info, parental_state=p_state,
        assurance_status=a_status, next_action=nxt, consent_eligibility=elig, limited=limited or restricted,
        verified_threshold=vthr, parental_option=parental_option,
    )


def can_access_adult_content(user: Optional[dict], today: Optional[date] = None) -> bool:
    """SINGURA functie care decide accesul la continut/functii 18+. Pozitiva: fara `age_assurance` verificat, SIGILAT
    si compatibil cu data nasterii (daca exista), raspunsul e False - indiferent de `age_category`."""
    return evaluate_access(user, today).adult_content_allowed


# Campurile necesare pentru a decide categoria EFECTIVA a unui utilizator. Orice citire a categoriei din DB trebuie sa
# le proiecteze (altfel `effective_category` nu are cu ce verifica sigiliul si intoarce "necunoscuta").
ACCESS_PROJECTION = {"_id": 0, "user_id": 1, "age_category": 1, "dob_enc": 1, "age_assurance": 1, "parental": 1}


def effective_category(user: Optional[dict], today: Optional[date] = None) -> Optional[str]:
    """Categoria folosita de chat / DM / grupuri / realtime. Derivata, nu citita brut din `age_category`:
      * "adult_18"  doar cu atestare 18 SIGILATA + DOB compatibil (editarea manuala a campului in DB nu ajunge);
      * "under_18"  pentru cont eligibil, ne-adult dovedit;
      * None        (necunoscuta => refuz in chat/grupuri) pentru cont blocat/limitat: varsta neverificata."""
    if not isinstance(user, dict):
        return None
    info = evaluate_access(user, today)
    if info.restricted or info.limited:
        return None
    return CAT_ADULT if info.age_category == CAT_ADULT else CAT_MINOR


TIER_UNDER_16 = "under_16"
TIER_16_17 = "16_17"
TIER_16_PLUS_DECLARED = "16_plus_declared"   # = contact_policy.TIER_16_PLUS_DECLARED


def contact_tier(user: Optional[dict], today: Optional[date] = None) -> Optional[str]:
    """Treapta de contact (prieteni / DM / grupuri / chat): "adult_18" | "16_17" | "under_16" | None.
    Derivata pe server, la fiecare apel, din DOB criptat + atestare sigilata + acord parental (nu din client):
      * None      pentru cont blocat/limitat (varsta neverificata) - ca `effective_category`;
      * adult_18  doar cu atestare 18 SIGILATA + DOB compatibil (identic cu `effective_category`);
      * 16_17     grupul 16+: cont VERIFICAT / cu acord parental, banda 16-17 sau 18+ fara atestare de adult;
      * 16_plus_declared  grupul 16+ pe baza varstei DECLARATE (fara provider): separat de adultii verificati;
      * under_16  grupul 16-: cont eligibil (varsta declarata sau acord parental) cu banda sub 16, sau orice banda nedeterminata (fail-closed).
    Singura pereche interzisa de contact_policy ramane 18+ <-> under_16."""
    cat = effective_category(user, today)
    if cat is None:
        return None
    if cat == CAT_ADULT:
        return CAT_ADULT
    info = evaluate_access(user, today)
    if info.band not in (BAND_16_17, BAND_ADULT):
        return TIER_UNDER_16
    # Grupul 16+. Un "18+" declarat dar neatestat NU e adult (nu primeste 18+), dar e >= 16 ca varsta declarata: intra in grupul 16+.
    # Varsta doar DECLARATA da treapta separata (`16_plus_declared`): grupul 16+ fara provider, separat de adultii verificati.
    return TIER_16_PLUS_DECLARED if info.consent_eligibility == ELIG_DECLARED else TIER_16_17


def derive_category_doc(user: Optional[dict]) -> dict:
    """Copie a documentului cu `age_category` INLOCUIT de TREAPTA de contact (derivata + verificata sigiliul:
    `adult_18` | `16_17` | `under_16` | None). Se da codului de contact (prieteni) in locul documentului brut din DB."""
    u = dict(user) if isinstance(user, dict) else {}
    u["age_category"] = contact_tier(user)
    return u


# Rute accesibile unui cont restrans (asteptare parentala / varsta lipsa dupa termen): doar ce trebuie ca
# utilizatorul sa iasa din starea restransa si sa-si exercite drepturile (GDPR).
RESTRICTED_ALLOWED_PREFIXES = (
    "/api/auth/me", "/api/auth/logout", "/api/age/", "/api/legal/", "/api/consent/", "/api/privacy/",
    "/api/account/data-export", "/api/parental/",
    # GDPR Art. 16: un cont restrans (ex. data nasterii introdusa gresit) trebuie sa isi poata corecta datele personale
    "/api/account/personal-data", "/api/account/email-change", "/api/account/dob-correction",
)


# Functii care cer consimtamant digital valid (prelucrari dincolo de contul de baza): social (prieteni, DM, grupuri,
# cautare utilizatori, colaboratori), continut generat de utilizator (publicare/editare jocuri, Studio, Shop, haine),
# plati (portofel, checkout). Pentru un cont LIMITAT (varsta declarata, neverificata) sunt refuzate pe BACKEND.
# NU sunt blocate: autentificare, setari, confidentialitate/export, documente legale, drepturile consumatorului
# (refund), raportari/moderare (DSA), explorarea si JOCUL in jocuri pentru toate varstele (fara chat - vezi
# `effective_category`).
CONSENT_FEATURE_PREFIXES = (
    "/api/friends", "/api/dm", "/ws/dm", "/api/groups", "/api/users/search", "/api/wallet", "/api/shop",
    "/api/clothes", "/api/consumer/checkout",
)
CONSENT_FEATURE_MUTATION_PREFIXES = ("/api/games", "/api/studio", "/api/sandbox")   # doar metode care scriu
_PLAY_PATH = re.compile(r"^/api/games/[^/]+/(play|instance/heartbeat|instance/leave)$")
_COLLAB_PATH = re.compile(r"^/api/games/[^/]+/(collaborators|testers)(/|$)")
_SAFE_METHODS = ("GET", "HEAD", "OPTIONS")


def path_requires_consent_features(path: str, method: str = "GET") -> bool:
    m = (method or "GET").upper()
    if any(path == p or path.startswith(p + "/") for p in CONSENT_FEATURE_PREFIXES):
        return True
    if _COLLAB_PATH.match(path):
        return True
    if m not in _SAFE_METHODS and any(path == p or path.startswith(p + "/") for p in CONSENT_FEATURE_MUTATION_PREFIXES):
        return not _PLAY_PATH.match(path)
    return False


def path_allowed_when_restricted(path: str) -> bool:
    return any(path == p.rstrip("/") or path.startswith(p) for p in RESTRICTED_ALLOWED_PREFIXES)


# ----------------------------------------------------------------------------- nivelul de joc "16+" (Community 16+)
# `16_plus` este DOAR o valoare de categorie a JOCURILOR (`games.age_category`), niciodata a utilizatorilor: categoria
# utilizatorului ramane `under_18` | `adult_18` (contact_policy / chat / DM / grupuri nu se schimba - protectia
# adult <-> minor ramane activa). Un joc `16_plus` e vizibil/jucabil pentru conturi cu banda declarata 16-17 sau 18+
# (DOB-ul e criptat pe server, clientul nu poate trimite categoria) si ascuns conturilor sub 16, fara varsta sau blocate.
CAT_16PLUS = "16_plus"
GAME_TIERS = (CAT_MINOR, CAT_16PLUS, CAT_ADULT)


def can_access_16plus_content(user: Optional[dict], today: Optional[date] = None) -> bool:
    """Poate acest cont vedea/juca jocuri 16+? DA pentru banda 16-17 sau 18+ (declarata pe server, sau prag-18 sigilat) si
    cont ne-restrans. NU pentru sub 16, varsta lipsa sau cont blocat (fail-closed). Functiile sociale / de publicare
    raman separate si cer in continuare verificare (vezi age_entitlement_service)."""
    info = evaluate_access(user, today)
    if info.restricted:
        return False
    return info.band in (BAND_16_17, BAND_ADULT)


def visible_game_tiers(user: Optional[dict], today: Optional[date] = None) -> tuple:
    """Nivelurile de joc vizibile unui cont (pentru filtrele de listare). Intotdeauna include `under_18`."""
    info = evaluate_access(user, today)
    if info.adult_content_allowed:
        return GAME_TIERS
    if (not info.restricted) and info.band in (BAND_16_17, BAND_ADULT):
        return (CAT_MINOR, CAT_16PLUS)
    return (CAT_MINOR,)
