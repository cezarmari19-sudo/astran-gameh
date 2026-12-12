"""Politica UNICA de moderare a mesajelor sociale (chat din joc, DM, chat de grup, text liber) - stdlib only.

Doua decizii, ambele PE SERVER (clientul nu poate ocoli nimic):

1. CE VEDE FIECARE TREAPTA (cuvinte vulgare):
   * 16+ (`16_17`, `16_plus_declared`, `adult_18`) pot injura liber intre ei: pentru ei se livreaza varianta "relaxata"
     (regulile `profanity` din chat_filter NU se aplica; `hate` / `self_harm` / `abuse` raman).
   * SUB 16: comportamentul vechi, neschimbat (toate regulile; textul mesajelor lor ramane filtrat pentru oricine).
   * Un mesaj al unui expeditor sub 16 ramane filtrat si pentru spectatorii 16+ (nu relaxam ce a scris un copil mai mic).

2. AMENINTARI (threat_detector.py): amenintarile REALE cu moartea / vatamarea grava se REFUZA la trimitere, indiferent de
   treapta expeditorului - ele nu trebuie sa ajunga la niciun utilizator 16+ (si e singura cale sigura: un mesaj de
   grup/joc ajunge la oricine din camera). Refuzul NU se aplica unei liste de cuvinte, ci verdictului contextual.

Raspunsul catre client are un cod stabil (THREAT_BLOCKED_CODE) si mesajul clar THREAT_BLOCKED_MESSAGE.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from astran_sandbox import contact_policy as CP
from astran_sandbox.chat_filter import CompiledRule, filter_text
from astran_sandbox.threat_detector import (
    THREAT_BLOCKED_CODE, THREAT_BLOCKED_MESSAGE, ThreatVerdict, assess,
)

log = logging.getLogger("astran.chat_moderation")

__all__ = [
    "THREAT_BLOCKED_CODE", "THREAT_BLOCKED_MESSAGE", "FREE_SPEECH_TIERS", "ModerationUnavailable",
    "is_free_speech_tier", "build_variants", "pick_text", "check_outgoing", "safe_for_display",
]

# Treptele pentru care injuraturile sunt permise (varsta declarata/verificata >= 16). Valori necunoscute => NU (fail-safe).
FREE_SPEECH_TIERS = frozenset({CP.TIER_16_17, CP.TIER_16_PLUS_DECLARED, CP.ADULT})


class ModerationUnavailable(RuntimeError):
    """Analiza nu a putut rula (bug/eroare neasteptata). Apelantul refuza mesajul (fail-closed): nu livram nimic neanalizat."""


def is_free_speech_tier(tier: Any) -> bool:
    return CP.tier_of(tier) in FREE_SPEECH_TIERS


def build_variants(text: str, compiled: list[CompiledRule], sender_tier: Any) -> tuple[str, Optional[str]]:
    """(safe, relaxed). `safe` = toate regulile (se arata sub 16). `relaxed` = fara regulile `profanity`, DOAR daca expeditorul
    e din treapta 16+ (altfel None: mesajul unui copil sub 16 nu se relaxeaza pentru nimeni)."""
    safe = filter_text(text, compiled).text
    if not is_free_speech_tier(sender_tier):
        return safe, None
    return safe, filter_text(text, compiled, profanity=False).text


def pick_text(*, sender_tier: Any, viewer_tier: Any, safe: str, relaxed: Optional[str]) -> str:
    """Textul pe care il vede un spectator (fara cazul adult->adult 'raw', tratat in chat_core.text_for).
    Relaxat doar intre doua trepte 16+; in orice alt caz (sau daca lipseste varianta relaxata, ex. mesaje vechi) => `safe`."""
    if relaxed is not None and is_free_speech_tier(sender_tier) and is_free_speech_tier(viewer_tier):
        return relaxed
    return safe


def check_outgoing(text: str) -> ThreatVerdict:
    """Verdictul pentru un mesaj de TRIMIS. Ridica ModerationUnavailable daca detectorul esueaza (fail-closed)."""
    try:
        return assess(text)
    except Exception as exc:  # noqa: BLE001
        log.error("threat_detector a esuat (%s) - mesajul se refuza", type(exc).__name__, exc_info=True)
        raise ModerationUnavailable("threat detector failed") from exc


def safe_for_display(text: str) -> bool:
    """True daca un text DEJA STOCAT poate fi aratat (defense-in-depth la citire: mesaje vechi, de dinainte de detector).
    Eroare => nu se arata."""
    try:
        return not assess(text).blocked
    except Exception:  # noqa: BLE001
        return False
