"""Politica de CONTINUT pentru publicari (jocuri, descrieri, scripturi, ...) - nivelurile de joc: toate varstele (`under_18`),
Community 16+ (`16_plus`) si 18+ (`adult_18`). Stdlib + `moderation_service` (reutilizat: audit cu lant de hash, cazuri
din proprie initiativa, decizii cu expunere de motive). NU creeaza un sistem de moderare paralel.

Ce face:
  * `evaluate_publication(tier, fields)` - functie PURA: clasifica textele unei publicari si intoarce un `Verdict`
    (`allow` | `review` | `reject`) + categoriile. Heuristica pe cuvinte-cheie RO/EN (cu normalizare diacritice/leet): e o
    prima bariera, nu un clasificator ML; fals-pozitivele ajung la revizuire umana, iar ce scapa se prinde prin
    raportare + decizie (moderation_service). Imaginile se verifica doar daca se inregistreaza un scanner
    (`register_image_scanner`); fara el NU sunt analizate (limitare cunoscuta).
  * `enforce_publication(...)` - aplica verdictul: respinge (cu jurnal de audit + strike) sau permite.
  * `open_review_case(...)` - pentru `review`, deschide un caz din proprie initiativa (decizia ramane umana).
  * Repetare: dupa N respingeri in 30 de zile se deschide un caz pe CONT pentru un moderator. Suspendarea nu e automata:
    decizia umana trece prin `moderation_service.decide` (expunere de motive DSA Art. 17, drept de plangere).

Reguli pe niveluri:
  * ORICE nivel: sexualizarea minorilor (`child_safety`), malware/phishing/frauda, activitati ilegale, jocuri de noroc cu
    bani reali.
  * `under_18` si `16_plus`: continut sexual explicit / pornografic; tematica de cazino/pariuri (si fara bani reali).
  * `under_18`: temele mature (violenta, horror, vulgaritati) cer nivelul 16+ (nu sunt "respinse", sunt mutate de nivel).
  * `16_plus`: violenta fictiva, horror, limbaj vulgar si teme mature sunt PERMISE (marcate `mature`).
  * `adult_18`: regulile 18+ existente nu se schimba aici (doar interdictiile valabile pe orice nivel).
"""
from __future__ import annotations

import logging
import os
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any, Callable, Iterable, Optional

from . import age_policy as AP
from . import moderation_service as MOD

log = logging.getLogger("astran.content_policy")

ACTION_ALLOW, ACTION_REVIEW, ACTION_REJECT = "allow", "review", "reject"

C_CHILD = "child_safety"
C_MALWARE = "malware_phishing_fraud"
C_ILLEGAL = "illegal_activity"
C_REAL_GAMBLING = "real_money_gambling"
C_SEXUAL = "sexual_explicit"
C_CASINO = "casino_gambling_theme"
C_MATURE_TIER = "mature_content_requires_16_plus"
C_IMAGE = "image_policy_violation"

# categorie interna -> categoria din moderation_service.CATEGORIES (pentru cazurile deschise)
_MOD_CATEGORY = {C_CHILD: "child_safety", C_MALWARE: "scam_fraud", C_ILLEGAL: "illegal_content",
                 C_REAL_GAMBLING: "illegal_content", C_SEXUAL: "sexual_content", C_CASINO: "other",
                 C_MATURE_TIER: "other", C_IMAGE: "sexual_content"}

HARD_ALL_TIERS = (C_CHILD, C_MALWARE, C_ILLEGAL, C_REAL_GAMBLING)
RESTRICTED_TIERS_ONLY = (C_SEXUAL, C_CASINO)        # interzise in under_18 si 16_plus
NON_ADULT_TIERS = (AP.CAT_MINOR, AP.CAT_16PLUS)

# ------------------------------------------------------------------------------------------------ normalizare
_LEET = str.maketrans({"0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "@": "a", "$": "s"})


def normalize(text: Any) -> str:
    """Minuscule, fara diacritice, spatii comprimate. Intoarce textul simplu + o varianta "leet" (0->o, 1->i, 3->e, ...)
    separate printr-un delimitator, ca "p0rn" sa fie prins fara sa stricam cifrele din "100 eur". Folosit DOAR pentru
    potrivire (nu se stocheaza)."""
    if not isinstance(text, str):
        return ""
    t = unicodedata.normalize("NFKD", text.lower())
    t = "".join(c for c in t if not unicodedata.combining(c))
    t = re.sub(r"\s+", " ", t)
    return t + " | " + t.translate(_LEET)


def _rx(*alts: str) -> "re.Pattern[str]":
    return re.compile(r"(?<![a-z])(?:" + "|".join(alts) + r")(?![a-z])")


# ------------------------------------------------------------------------------------------------ reguli (RO + EN)
_SEXUAL = _rx(r"porn\w*", r"xxx", r"hentai", r"nsfw", r"erotic\w*", r"sex\s*explicit\w*", r"explicit\s*sex\w*", r"sex\s*game",
              r"joc(?:uri)?\s*(?:de\s*)?sex\w*", r"strip\s*poker", r"strip\s*tease", r"nud(?:e|uri|itate)\b", r"naked",
              r"onlyfans", r"fetis\w*", r"fetish\w*", r"orgi\w*", r"orgy", r"masturb\w*", r"sexual\s*content", r"continut\s*sexual")
_MINOR_WORDS = _rx(r"copil\w*", r"copii", r"minor\w*", r"child\w*", r"kid", r"kids", r"underage", r"under\s*age", r"toddler",
                   r"elev\w*", r"schoolgirl", r"schoolboy", r"preteen", r"pre\s*teen", r"loli\w*", r"shota")
_MALWARE = _rx(r"ransomware", r"keylogger", r"key\s*logger", r"stealer", r"phishing", r"credential\s*harvest\w*", r"botnet",
               r"ddos", r"trojan", r"rootkit", r"spyware", r"ip\s*grabber", r"token\s*grabber", r"cookie\s*stealer",
               r"fake\s*login", r"steal\s*(?:the\s*)?(?:passwords?|cookies?|tokens?|accounts?|cards?)",
               r"fura\w*\s*(?:parole\w*|conturi\w*|carduri\w*|date\s*bancare)", r"pagina\s*(?:de\s*)?login\s*fals\w*",
               r"inselaciune\s*online", r"scam\s*page", r"carding", r"card\s*dump\w*", r"exploit\s*kit", r"drainer")
_ILLEGAL = _rx(r"(?:buy|sell|vinde\w*|cumpara\w*)\s*(?:illegal\s*)?(?:drugs?|droguri\w*|cocaine|cocaina|heroin\w*|meth\w*)",
               r"fake\s*(?:id|passport|documents?)", r"acte\s*false", r"carte\s*de\s*identitate\s*falsa", r"counterfeit\w*",
               r"bani\s*falsi", r"money\s*laundering", r"spalare\s*de\s*bani", r"human\s*trafficking", r"trafic\s*de\s*persoane",
               r"(?:buy|sell|vinde\w*|cumpara\w*)\s*(?:illegal\s*)?(?:arme|weapons?|guns?)\s*(?:fara|illegal\w*|black\s*market)")
_CASINO = _rx(r"casino\w*", r"cazino\w*", r"gambl\w*", r"jocuri?\s*de\s*noroc", r"slots?\s*machines?", r"slot\s*game\w*",
              r"sloturi", r"black\s*jack", r"blackjack", r"roulette", r"ruleta", r"sportsbook", r"betting", r"pariuri\w*",
              r"pariaza", r"pariu", r"jackpot", r"poker", r"loto", r"lottery", r"loterie", r"baccarat")
_REAL_MONEY = _rx(r"real\s*money", r"bani\s*reali", r"cash\s*out", r"cashout", r"withdraw\w*", r"retragere\w*", r"retrage\w*",
                  r"depozit\w*", r"deposit\w*", r"paypal", r"stripe", r"crypto\w*", r"bitcoin", r"\d+\s*(?:eur|euro|ron|lei|usd)",
                  r"(?:eur|euro|ron|lei|usd)\s*\d+", r"castig\w*\s*bani", r"win\s*money", r"win\s*cash", r"cash\s*prize", r"premii?\s*in\s*bani")
_MATURE = _rx(r"horror", r"groaza", r"gore", r"bloody", r"sangeros\w*", r"blood\s*and\s*gore", r"slasher", r"torture", r"tortur\w*", r"murder\w*",
              r"cadavr\w*", r"graphic\s*violence", r"extreme\s*violence", r"violenta\s*(?:grafica|extrema)", r"strong\s*language",
              r"limbaj\s*vulgar", r"vulgar\s*language", r"profanity", r"mature", r"matur\w*", r"adult\s*themes?", r"teme\s*mature")
_DEATH_THREAT = _rx(r"(?:o\s*sa|am\s*sa|voi|vreau\s*sa|trebuie\s*sa|ar\s*trebui\s*sa)\s*(?:te|il|o|va|ii)?\s*(?:omor|ucid|injunghi|impusc|sugrum)\w*",
                    r"te\s*(?:omor|ucid|injunghi|impusc|sugrum)\w*", r"(?:ti)?\s*(?:fac\s*felul|iti\s*tai\s*gatul)",
                    r"(?:i|i\s*will|i\s*am\s*going\s*to|i\s*m\s*going\s*to|gonna|going\s*to)\s*(?:kill|murder|stab|shoot|strangle)\s*(?:you|u|ya)",
                    r"(?:you\s*are|you\s*re|u\s*r)\s*(?:going\s*to\s*)?(?:dead|die)", r"(?:will|gonna)\s*(?:find|hunt)\s*you\s*(?:and\s*)?(?:kill|end)",
                    r"kill\s*(?:you|u)\s*(?:and|in|tonight|tomorrow)", r"death\s*threat")


def _hits(rx: "re.Pattern[str]", text: str) -> bool:
    return bool(rx.search(text))


def detect_death_threat(text: Any) -> bool:
    """Amenintare cu moartea in text liber (chat/DM/grup) - interzisa pe ORICE nivel, inclusiv 16+ (unde injuraturile sunt
    permise). Functie PURA, gata de legat in lantul de filtrare a chatului."""
    return _hits(_DEATH_THREAT, normalize(text))


# ------------------------------------------------------------------------------------------------ verdict
@dataclass
class Verdict:
    action: str = ACTION_ALLOW
    categories: list = field(default_factory=list)       # categorii interne care au declansat
    mature: bool = False                                  # tematica matura detectata (permisa doar pe 16+/18+)
    fields_hit: dict = field(default_factory=dict)        # categorie -> [campuri]
    tier: str = AP.CAT_MINOR
    needs_tier: Optional[str] = None                      # nivelul minim potrivit cand tema e prea matura

    @property
    def rejected(self) -> bool:
        return self.action == ACTION_REJECT

    def public(self) -> dict:
        """Ce vede utilizatorul: categoria, NU cuvantul care a declansat."""
        return {"code": "content_policy_violation" if self.rejected else "content_policy_review",
                "categories": list(self.categories), "needs_tier": self.needs_tier, "tier": self.tier}


class ContentRejected(Exception):
    def __init__(self, verdict: Verdict):
        super().__init__("content_policy_violation")
        self.verdict = verdict

    def detail(self) -> dict:
        return {**self.verdict.public(), "message": "Content not allowed in this category"}


_IMAGE_SCANNER: Optional[Callable[[str], Iterable[str]]] = None


def register_image_scanner(fn: Optional[Callable[[str], Iterable[str]]]) -> None:
    """Inregistreaza un scanner de imagini extern: `fn(url) -> lista de categorii interne` (ex. [C_SEXUAL]). Fara scanner,
    imaginile NU sunt analizate de aceasta politica."""
    global _IMAGE_SCANNER
    _IMAGE_SCANNER = fn


def image_scanner_configured() -> bool:
    return _IMAGE_SCANNER is not None


# campurile (nume) tratate ca "script": o potrivire acolo nu respinge automat (poate fi comentariu/nume de variabila),
# ci merge la revizuire umana - exceptand sexualizarea minorilor, care respinge mereu.
_SCRIPT_FIELDS = ("script", "scripts", "code", "source")


def evaluate_publication(tier: Optional[str], fields: dict) -> Verdict:
    """Clasifica o publicare. `fields`: nume -> text (title, description, category, subgenre, script, ...) sau, pentru
    imagini, `thumbnail_url`/`image_urls` (verificate doar cu un scanner inregistrat). Tier necunoscut => tratat ca
    `under_18` (cel mai strict, fail-closed)."""
    tier = tier if tier in AP.GAME_TIERS else AP.CAT_MINOR
    v = Verdict(tier=tier)
    hard: dict = {}
    soft: dict = {}          # categorie -> campuri (doar in campuri de script => revizuire)

    casino_fields: list = []
    real_money_seen = [False]     # "casino" intr-un camp + "bani reali" in ORICARE camp = gambling cu bani reali

    def add(cat: str, name: str, is_script: bool) -> None:
        bucket = soft if (is_script and cat != C_CHILD) else hard
        bucket.setdefault(cat, [])
        if name not in bucket[cat]:
            bucket[cat].append(name)

    for name, raw in (fields or {}).items():
        if name in ("thumbnail_url", "image_urls", "images"):
            continue
        txt = normalize(raw)
        if not txt:
            continue
        is_script = name in _SCRIPT_FIELDS
        sexual = _hits(_SEXUAL, txt)
        if sexual and _hits(_MINOR_WORDS, txt):
            add(C_CHILD, name, is_script)                       # sexual + referire la minori, in acelasi camp
        if _hits(_MALWARE, txt):
            add(C_MALWARE, name, is_script)
        if _hits(_ILLEGAL, txt):
            add(C_ILLEGAL, name, is_script)
        casino = _hits(_CASINO, txt)
        if casino:
            casino_fields.append((name, is_script))
        if _hits(_REAL_MONEY, txt):
            real_money_seen[0] = True
        if tier in NON_ADULT_TIERS:
            if sexual:
                add(C_SEXUAL, name, is_script)
            if casino:
                add(C_CASINO, name, is_script)
        if (not is_script) and _hits(_MATURE, txt):
            v.mature = True            # in cod (nume de variabile/comentarii) tematica NU muta jocul de nivel

    if casino_fields and real_money_seen[0]:
        for name, is_script in casino_fields:
            add(C_REAL_GAMBLING, name, is_script)

    # imagini: doar cu scanner inregistrat
    if _IMAGE_SCANNER is not None:
        urls = []
        for key in ("thumbnail_url",):
            if isinstance((fields or {}).get(key), str):
                urls.append(fields[key])
        for key in ("image_urls", "images"):
            val = (fields or {}).get(key)
            if isinstance(val, (list, tuple)):
                urls.extend(u for u in val if isinstance(u, str))
        for u in urls[:10]:
            try:
                for cat in (_IMAGE_SCANNER(u) or ()):
                    if cat in HARD_ALL_TIERS or (cat in RESTRICTED_TIERS_ONLY and tier in NON_ADULT_TIERS):
                        hard.setdefault(cat, []).append("image")
            except Exception:  # noqa: BLE001 - un scanner defect nu blocheaza publicarea, dar se logheaza
                log.warning("image scanner failed; image not analysed")

    if hard:
        v.action = ACTION_REJECT
        v.categories = sorted(hard)
        v.fields_hit = hard
        return v
    if soft:
        v.action = ACTION_REVIEW
        v.categories = sorted(soft)
        v.fields_hit = soft
        return v
    if v.mature and tier == AP.CAT_MINOR:
        # tema prea matura pentru "toate varstele": se cere nivelul 16+ (nu e continut interzis)
        v.action = ACTION_REJECT
        v.categories = [C_MATURE_TIER]
        v.needs_tier = AP.CAT_16PLUS
    return v


# ------------------------------------------------------------------------------------------------ strikes + audit
STRIKE_WINDOW = timedelta(days=30)
SYSTEM_ACTOR = {"user_id": "system", "is_moderator": True, "username": "system"}


def strike_threshold() -> int:
    try:
        return max(1, int(os.environ.get("ASTRAN_CONTENT_STRIKE_THRESHOLD", "3")))
    except ValueError:
        return 3


async def _audit(db, event: str, user_id: Optional[str], verdict: Verdict, target_type: str, target_id: Optional[str]) -> None:
    try:
        await MOD.audit(db, event_type=event, actor_id=None, actor_role="system", action=event, outcome=verdict.action,
                        details={"subject_user_id": user_id, "target_type": target_type, "target_id": target_id,
                                 "tier": verdict.tier, "categories": verdict.categories,
                                 "fields": {k: v for k, v in verdict.fields_hit.items()}})
    except Exception:  # noqa: BLE001 - jurnalul nu poate sa transforme un refuz intr-o publicare
        log.exception("content policy audit failed")


async def record_strike(db, user_id: str, verdict: Verdict) -> int:
    """Inregistreaza o respingere si, la pragul de repetare, deschide un caz pe cont pentru un moderator (o data / fereastra)."""
    now = MOD.now_utc()
    await db.content_policy_strikes.insert_one({"strike_id": MOD.new_id("cps_"), "user_id": user_id, "at": now,
                                                "tier": verdict.tier, "categories": verdict.categories})
    since = now - STRIKE_WINDOW
    n = len(await db.content_policy_strikes.find({"user_id": user_id, "at": {"$gte": since}}, {"_id": 0, "strike_id": 1}).to_list(1000))
    if n >= strike_threshold():
        u = await db.users.find_one({"user_id": user_id}, {"_id": 0, "content_strike_case_at": 1}) or {}
        last = MOD.aware(u.get("content_strike_case_at"))
        if not (last and last > since):
            try:
                await MOD.open_own_initiative_case(
                    db, SYSTEM_ACTOR, target_type="user", target_id=user_id,
                    category=_MOD_CATEGORY.get((verdict.categories or [C_ILLEGAL])[0], "other"),
                    summary=f"Automated: {n} content-policy rejections in {STRIKE_WINDOW.days} days; review for account action.",
                    automated_detection=True)
                await db.users.update_one({"user_id": user_id}, {"$set": {"content_strike_case_at": now}})
            except Exception:  # noqa: BLE001
                log.exception("could not open repeat-offender case")
    return n


async def enforce_publication(db, user: dict, tier: Optional[str], fields: dict, *, target_type: str = "game",
                              target_id: Optional[str] = None) -> Verdict:
    """Apeleaza ULTIMA validare inainte de scriere. `reject` => jurnal + strike + `ContentRejected`; `allow`/`review` =>
    intoarce verdictul (pentru `review`, apelantul deschide cazul dupa ce continutul exista: `open_review_case`)."""
    v = evaluate_publication(tier, fields)
    uid = (user or {}).get("user_id")
    if v.rejected:
        await _audit(db, "auto_content_rejected", uid, v, target_type, target_id)
        if uid and v.categories != [C_MATURE_TIER]:       # mutarea de nivel nu e o incalcare => fara strike
            try:
                await record_strike(db, uid, v)
            except Exception:  # noqa: BLE001
                log.exception("strike not recorded")
        raise ContentRejected(v)
    if v.action == ACTION_REVIEW:
        await _audit(db, "auto_content_flagged", uid, v, target_type, target_id)
    return v


async def open_review_case(db, verdict: Verdict, *, target_type: str, target_id: str) -> Optional[dict]:
    """Pentru verdict `review`: caz din proprie initiativa, decizia o ia un moderator (nimic nu e sters automat)."""
    if verdict.action != ACTION_REVIEW:
        return None
    try:
        # un singur caz automat deschis per continut (salvari repetate nu inunda coada moderatorilor)
        dup = await db.reports.find_one({"target_type": target_type, "target_id": target_id, "automated_detection": True,
                                         "status": {"$in": list(MOD.OPEN_STATUSES)}}, {"_id": 0, "report_id": 1})
        if dup:
            return {"report_id": dup["report_id"], "status": "pending", "kind": MOD.KIND_OWN, "duplicate": True}
        return await MOD.open_own_initiative_case(
            db, SYSTEM_ACTOR, target_type=target_type, target_id=target_id,
            category=_MOD_CATEGORY.get((verdict.categories or [C_ILLEGAL])[0], "other"),
            summary="Automated: possible policy match in script text; human review required.", automated_detection=True)
    except Exception:  # noqa: BLE001
        log.exception("could not open review case")
        return None
