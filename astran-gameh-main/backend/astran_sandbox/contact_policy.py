"""Politica CENTRALA de contact intre categorii de varsta (prietenii + mesagerie privata).

Unica sursa de adevar pentru intrebarea "au voie acesti doi utilizatori sa intre in contact privat?".
Folosita de: cereri de prietenie, acceptare, auto-acceptare, deschiderea unui DM, trimiterea unui mesaj,
lista de conversatii, istoric, livrarea in timp real. Modul fara dependinte externe (doar stdlib).

REGULA (simetrica, aplicata PE SERVER) - pe TREPTE de varsta:
  * 18+    <-> 18+    : permis
  * 16-17  <-> 18+    : permis (chat de grup, DM daca prietenia permite, grupuri comune); la fel 16+ DECLARAT <-> 18+
  * 16-17  <-> 16-17  : permis
  * sub 16 <-> sub 16 / 16-17 : permis (regulile normale ale platformei)
  * sub 16 <-> 18+    : INTERZIS, in ambele directii (singura pereche blocata)

TREAPTA vine EXCLUSIV din DB (age_policy.contact_tier: DOB criptat + atestare sigilata + acord parental). Clientul
nu o poate trimite. Valorile vechi `under_18` / `False` (treapta nedeterminata) => tratate ca SUB 16 (fail-closed:
nu deschid contactul cu adultii); `adult_18` / `True` => 18+. Lipsa / necunoscut => refuz.

CONFIGURARE: ASTRAN_BLOCK_ADULT_TO_MINOR_FRIEND_REQUESTS
  * ACTIV IMPLICIT: variabila lipsa, goala, "1", "true", o valoare gresita sau un typo => protectia RAMANE activa.
  * Se dezactiveaza DOAR cu o valoare explicita si inechivoca: "0", "false", "off", "no", "disabled"
    (insensibil la majuscule/spatii) - si atunci se logheaza un avertisment CRITICAL la fiecare verificare.
  * Variabila se citeste intr-un SINGUR loc (aici), la fiecare verificare - nu la import - ca o schimbare
    de mediu sau un test sa nu lase o valoare "inghetata".
"""
from __future__ import annotations

import logging
import os
from typing import Any, Mapping, Optional

log = logging.getLogger("astran.contact_policy")

ENV_VAR = "ASTRAN_BLOCK_ADULT_TO_MINOR_FRIEND_REQUESTS"
ADULT = "adult_18"
TIER_UNDER_16 = "under_16"
TIER_16_17 = "16_17"
# Grupul 16+ pe baza VARSTEI DECLARATE (fara provider extern): cont >= 16 declarat pe server, neatestat. Intra in grupul 16+ si poate
# comunica cu orice alt cont din grupurile 16+/16- SI cu adultii 18+ (decizie de produs: varsta declarata e suficienta).
# Doar SUB 16 ramane separat de adulti.
TIER_16_PLUS_DECLARED = "16_plus_declared"
TIERS = frozenset({TIER_UNDER_16, TIER_16_17, TIER_16_PLUS_DECLARED, ADULT})
_ADULT_SEPARATED_FROM = frozenset({TIER_UNDER_16})   # 16+ declarat NU mai e separat de adulti (decizie de produs)

# Singurele valori care opresc protectia. Orice altceva (inclusiv lipsa/gol/typo) o lasa PORNITA.
_EXPLICIT_OFF = frozenset({"0", "false", "off", "no", "disabled"})

# Cod stabil + mesaj GENERIC: nu spune care dintre cei doi e minor (nu dezvaluim categoria de varsta a nimanui).
DENIED_CODE = "contact_restricted"
DENIED_MESSAGE = "You cannot contact this user because of safety restrictions."


def protection_enabled(environ: Optional[Mapping[str, str]] = None) -> bool:
    """True = protectia Adult<->Minor e activa (implicit). False doar la dezactivare explicita."""
    env = os.environ if environ is None else environ
    raw = env.get(ENV_VAR)
    if raw is None:
        return True
    if raw.strip().lower() in _EXPLICIT_OFF:
        log.critical("%s este dezactivata explicit (%r): adultii pot contacta minori! Nu e recomandat in productie.",
                     ENV_VAR, raw)
        return False
    return True


def is_adult_category(category: Any) -> bool:
    """Strict: doar exact 'adult_18' e adult. None / '' / 'adult' / 'ADULT_18' / orice altceva => nu e adult."""
    return category == ADULT


def tier_of(value: Any) -> Optional[str]:
    """Normalizeaza la o TREAPTA de contact: 'adult_18' | '16_17' | 'under_16' | None (necunoscuta).
    Compatibilitate fail-closed: True -> adult; False / 'under_18' (vechea categorie "minor", fara treapta) -> SUB 16,
    adica nu deschide contactul cu adultii. Orice alta valoare (None, '', 'ADULT_18', tip gresit) => None."""
    if value is True:
        return ADULT
    if value is False:
        return TIER_UNDER_16
    if isinstance(value, str):
        if value in TIERS:
            return value
        if value == "under_18":
            return TIER_UNDER_16
    return None


def _pair_ok(a: str, b: str) -> bool:
    """Un adult nu comunica cu un utilizator SUB 16. Restul perechilor (16-17 verificat sau 16+ declarat <-> 18+) sunt permise."""
    return not ((a == ADULT and b in _ADULT_SEPARATED_FROM) or (b == ADULT and a in _ADULT_SEPARATED_FROM))


def contact_allowed_flags(adult_a: Any, adult_b: Any, environ: Optional[Mapping[str, str]] = None) -> bool:
    """Valori brute (bool 'e adult' din cod vechi SAU o treapta). Necunoscut => tratat ca SUB 16 (comportamentul
    vechi "necunoscut = minor": fail-closed fata de adulti, neschimbat fata de minori)."""
    if not protection_enabled(environ):
        return True
    a = tier_of(adult_a) or TIER_UNDER_16
    b = tier_of(adult_b) or TIER_UNDER_16
    return _pair_ok(a, b)


def contact_allowed(category_a: Any, category_b: Any, environ: Optional[Mapping[str, str]] = None) -> bool:
    """Pot cele doua treapte/categorii de varsta (din DB) sa intre in contact privat? Simetrica. Doar siruri sunt
    acceptate aici (un bool/alt tip dintr-o sursa corupta => necunoscut => tratat ca sub 16)."""
    a = category_a if isinstance(category_a, str) else None
    b = category_b if isinstance(category_b, str) else None
    return contact_allowed_flags(a, b, environ)


def users_contact_allowed(user_a: Optional[dict], user_b: Optional[dict],
                          environ: Optional[Mapping[str, str]] = None) -> bool:
    """Pe documente de utilizator cu `age_category` = treapta derivata (age_policy.derive_category_doc).
    Utilizator lipsa (None) => interzis (fail-closed)."""
    if user_a is None or user_b is None:
        return False
    return contact_allowed(user_a.get("age_category"), user_b.get("age_category"), environ)


# ---------------------------------------------------------------------------------------------------------------
# GRUPURI + CHAT (aceeasi politica, aceeasi sursa de adevar). Spre deosebire de prietenii/DM de mai sus (unde lipsa
# categoriei = minor, fail-closed), aici avem o stare TREI-valorica: `under_18` | `adult_18` | None (necunoscuta).
# Un cont cu varsta necunoscuta NU e presupus nici adult, nici minor: nu intra in grupuri si nu comunica deloc
# prin chat (grup / joc) - nu exista valoare implicita nesigura.
# ---------------------------------------------------------------------------------------------------------------
MINOR = "under_18"
VALID_CATEGORIES = frozenset({MINOR, ADULT, TIER_UNDER_16, TIER_16_17, TIER_16_PLUS_DECLARED})

CODE_AGE_UNKNOWN = "age_category_unknown"
CODE_AGE_MISMATCH = "contact_restricted"            # acelasi cod stabil/generic ca in DM: nu dezvaluie care parte e minor
CODE_GROUP_REVIEW = "group_age_review_required"     # grup mostenit, cu categorie nerezolvata (vezi group_age_migration)

MESSAGES = {
    CODE_AGE_UNKNOWN: "Your account does not have a verified age category yet, so this feature is unavailable.",
    CODE_AGE_MISMATCH: DENIED_MESSAGE,
    CODE_GROUP_REVIEW: "This Group is under a safety review and is not accepting new activity right now.",
}


def category_of(value: Any) -> Optional[str]:
    """Categoria STRICTA: 'under_18' (legacy) | 'under_16' | '16_17' | 'adult_18'; orice altceva (lipsa, None, '', 'ADULT_18', 'adult', tip
    gresit) => None = necunoscuta. NU se intoarce niciodata o valoare presupusa."""
    return value if isinstance(value, str) and value in VALID_CATEGORIES else None


def user_category(user: Optional[dict]) -> Optional[str]:
    """Categoria unui document de utilizator din DB (None daca utilizatorul lipseste sau categoria e necunoscuta)."""
    return category_of(user.get("age_category")) if isinstance(user, dict) else None


def same_group_allowed(category_a: Any, category_b: Any, environ: Optional[Mapping[str, str]] = None) -> Optional[str]:
    """Pot doua categorii sa coexiste intr-un grup / sa comunice in chat? Intoarce None daca da, altfel CODUL refuzului.
    Necunoscuta (oricare parte) => refuz CODE_AGE_UNKNOWN, INDIFERENT de variabila de mediu (nu exista un
    comportament sigur de presupus). Adult<->minor => refuz CODE_AGE_MISMATCH (cu aceeasi regula `contact_allowed`
    ca la DM/prietenii, deci inclusiv acelasi intrerupator explicit)."""
    a, b = category_of(category_a), category_of(category_b)
    if a is None or b is None:
        return CODE_AGE_UNKNOWN
    return None if contact_allowed(a, b, environ) else CODE_AGE_MISMATCH


def chat_allowed(sender_category: Any, recipient_category: Any, environ: Optional[Mapping[str, str]] = None) -> bool:
    """Comoditate booleana pentru livrarea mesajelor (grup / joc): True doar daca ambele categorii sunt cunoscute
    si compatibile."""
    return same_group_allowed(sender_category, recipient_category, environ) is None

