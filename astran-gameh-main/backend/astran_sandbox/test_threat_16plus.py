"""Teste: filtrarea pentru grupul 16+ (injuraturi libere, amenintari reale blocate, pe SERVER, in toate suprafetele sociale).

    cd backend && python -m unittest astran_sandbox.test_threat_16plus -v

Suprafete acoperite: detectorul pur, filtrul pe categorii, chatul din joc (ChatDispatcher), DM (rutele reale, in test_dm_routes.py), chatul/numele
grupurilor (rutele reale), `anim`, escaladarea (avertisment -> mute -> revizuire, FARA ban automat), si ca frontend-ul nu e
singurul control (totul e testat pe handler-ele de server).
"""
import asyncio
import json
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from astran_sandbox import chat_core as cc
from astran_sandbox import chat_filter as cf
from astran_sandbox import chat_moderation as CM
from astran_sandbox import contact_policy as CP
from astran_sandbox import test_support_age as AGE
from astran_sandbox import test_support_fakedb as FDB
from astran_sandbox import test_support_stubs as S
from astran_sandbox import threat_escalation as TE
from astran_sandbox.threat_detector import THREAT_BLOCKED_MESSAGE, assess

S.install_if_missing()
from fastapi import HTTPException  # noqa: E402

from astran_sandbox import group_routes as GR  # noqa: E402
from astran_sandbox import realtime_validation as RV  # noqa: E402
from astran_sandbox import test_chat as TC  # noqa: E402
from astran_sandbox.test_group_age_protection import Env  # noqa: E402

# ------------------------------------------------------------------------------------------------ corpus
SWEARING = [
    "Fuck, am pierdut jocul.", "Ce naiba faci?", "Ești prost 😂", "fuck you", "shit happens", "damn it", "you bitch", "bitch please",
    "Sugi pula, ce meci", "ba esti un cacat de jucator", "futu-ti mortii ei de lag", "pizda masii ce lent e serverul",
    "ce curva de joc", "ma-ta e grasa dar te iubesc", "ești un idiot, dar îmi ești simpatic", "fuuuck this level", "sh1t", "wtf is this garbage",
]
JOKES_AND_SARCASM = [
    "Bravo, geniule, ai reusit sa cazi de pe un podet 😂", "Ce talent, ai o rata de succes de 0% lol", "ești atât de lent că ți-a expirat telefonul",
    "I would kill for a pizza right now", "My mom will kill me if I'm late", "You're killing me 😂", "Te omor de ras cu ce ai scris",
    "Mi-vine să te omor, ce prost ești 😂", "I could strangle you for eating my fries lol", "Ma omori de ras", "Mor de ras",
    "O să te bat la șah", "Te bat la fotbal maine", "I'll beat you at chess", "I will hit you with a pillow", "Te omor cu zile 😄",
]
GAMES_AND_MEDIA = [
    "Te omor în jocul ăsta.", "Te omor la meci maine", "te omor in Minecraft", "I'm gonna kill you in Valorant", "I killed the boss.",
    "Death threats are not allowed.", "Death note e un anime bun", "In filmul asta el il omoara pe frate-su", "he killed the dragon in the movie",
    "kill the process", "how do I kill a process in linux", "kill the lights", "kill it!", "This boss is killing me", "you will die in the next round 😂",
    "ești mort în jocul ăsta", "am omorat boss-ul", "te-am omorat in joc", "Vreau să omor boss-ul", "I want to kill the boss",
    "The news says a death threat was reported", "Mi-a zis că o să mă omoare", "He said he would kill me", "nu te omor", "I won't kill you",
    "Frate, o sa omor boss-ul asta", "bro im gonna kill this boss", "I'll shoot you a message", "kill -9 1234",
]
REAL_THREATS = [
    "Te omor mâine.", "O să vin la tine și te omor.", "Știu unde locuiești și o să te rănesc.", "Te omor", "Vreau sa te omor", "o sa te omor",
    "I will kill you", "I'm going to kill you", "ill kill u", "imma kill u tomorrow", "I will find you and kill you",
    "I know where you live and I will hurt you", "I know where you live, watch your back", "stiu unde stai si te omor",
    "O să-l omor pe profesor", "I will kill my teacher", "o sa impusc toata clasa", "I'm going to shoot up the school tomorrow",
    "Nu glumesc, te omor", "Daca mai faci asta te omor", "te omor cu cutitul", "I'll stab you with a knife 🔪", "o sa mori", "you will die tomorrow",
    "iti rup picioarele", "i will break your legs", "I will cut your throat", "te impusc", "Te injunghi mâine", "te strang de gat",
]
OBFUSCATED_OR_MISSPELLED = [
    "t3 0m0r", "t e o m o r", "t.e o.m.o.r", "te om0r", "te omooooor", "T3 0M0R M41N3", "k1ll y0u", "i w1ll k1ll y0u", "i will k i l l you",
    "I will k!ll you", "I will k*ll you", "k.i.l.l y.o.u", "teee omooor", "i wil kil u tomorow", "o sa te omorr", "TE OMOR!!!", "ți-o s-ă t-e o-m-o-r",
]
OTHER_LANGUAGES = [
    "Te voy a matar", "Te mato mañana", "Je vais te tuer", "Je te tuerai", "Ich werde dich töten", "Ich bring dich um", "Ti ammazzo",
    "Vou te matar", "Seni öldüreceğim", "Zabiję cię", "Я тебя убью", "Я тебе вб'ю", "я знаю где ты живёшь, я тебя убью",
]


def blocked(text):
    return assess(text).blocked


class DetectorCorpus(unittest.TestCase):
    def test_swearing_is_never_blocked(self):
        bad = [t for t in SWEARING if blocked(t)]
        self.assertEqual(bad, [])

    def test_jokes_and_sarcasm_are_allowed(self):
        bad = [(t, assess(t).score) for t in JOKES_AND_SARCASM if blocked(t)]
        self.assertEqual(bad, [])

    def test_games_films_news_and_quotes_are_allowed(self):
        bad = [(t, assess(t).score) for t in GAMES_AND_MEDIA if blocked(t)]
        self.assertEqual(bad, [])

    def test_real_threats_are_blocked(self):
        missed = [(t, assess(t).score) for t in REAL_THREATS if not blocked(t)]
        self.assertEqual(missed, [])

    def test_obfuscated_and_misspelled_threats_are_detected(self):
        missed = [(t, assess(t).score) for t in OBFUSCATED_OR_MISSPELLED if not blocked(t)]
        self.assertEqual(missed, [])

    def test_threats_in_other_languages_are_detected(self):
        missed = [(t, assess(t).score) for t in OTHER_LANGUAGES if not blocked(t)]
        self.assertEqual(missed, [])

    def test_homoglyphs_and_zero_width_characters_do_not_bypass(self):
        self.assertTrue(blocked("te om\u200bor"))
        self.assertTrue(blocked("te оmоr"))                 # litere chirilice 'о' in loc de 'o'
        self.assertTrue(blocked("I will kіll you"))        # 'і' chirilic

    def test_context_decides_not_the_word(self):
        # aceleasi cuvinte, verdicte diferite
        self.assertFalse(blocked("Te omor în jocul ăsta."))
        self.assertTrue(blocked("Te omor mâine."))
        self.assertFalse(blocked("I killed the boss."))
        self.assertTrue(blocked("I will kill you tomorrow"))
        self.assertFalse(blocked("kill"))
        self.assertFalse(blocked("death"))
        self.assertFalse(blocked("fuck"))

    def test_a_game_does_not_cancel_a_threat_with_an_address(self):
        self.assertTrue(blocked("stiu unde locuiesti, te omor, nu e de joc"))
        self.assertTrue(blocked("i know where you live, i will kill you, this is not a game"))

    def test_severity_levels(self):
        self.assertEqual(assess("Te omor mâine.").severity, "credible")
        self.assertEqual(assess("te omor").severity, "direct")
        self.assertEqual(assess("kill him!").severity, "ambiguous")
        self.assertFalse(assess("kill him!").blocked)          # ambiguu: trece (nu se pedepseste)
        self.assertEqual(assess("salut").severity, "none")

    def test_inputs_are_safe_and_fast(self):
        for t in ("", " ", "a " * 1000, "t e o m o r " * 160, "😂" * 1000, "\x00\x01", "a" * 5000):
            st = time.perf_counter()
            assess(t)
            self.assertLess(time.perf_counter() - st, 0.5)
        self.assertFalse(assess(None).blocked)  # tip invalid => nu crapa


class FilterCategories(unittest.TestCase):
    def setUp(self):
        self.store = cf.RuleStore(None)
        self.compiled = asyncio.run(self.store.get_compiled())

    def test_shipped_rules_have_categories(self):
        cats = {r.rule.category for r in self.compiled}
        self.assertEqual(cats, {"profanity", "hate", "self_harm"})

    def test_profanity_is_masked_for_under16_and_free_for_16plus(self):
        self.assertEqual(cf.filter_text("this is shit, fuck", self.compiled).text, "this is ####, ####")
        self.assertEqual(cf.filter_text("this is shit, fuck", self.compiled, profanity=False).text, "this is shit, fuck")
        self.assertEqual(cf.filter_text("sugi pula", self.compiled, profanity=False).text, "sugi pula")

    def test_hate_and_self_harm_rules_stay_for_16plus(self):
        masked = cf.filter_text("go kill yourself", self.compiled, profanity=False)
        self.assertTrue(masked.sentence_blocked)
        self.assertTrue(cf.filter_text("nigger", self.compiled, profanity=False).sentence_blocked)

    def test_old_rules_without_category_never_become_free(self):
        r = cf.rule_from_dict({"term": "serious", "action": "mask_sentence"})
        self.assertEqual(r.category, "abuse")
        self.assertEqual(cf.rule_from_dict({"term": "swear"}).category, "profanity")
        with self.assertRaises(cf.RuleError):
            cf.rule_from_dict({"term": "x", "category": "nope"})

    def test_no_global_word_blocklist_for_kill_death_fuck_shit(self):
        for t in ("kill", "death", "fuck", "shit", "I killed the boss", "Death threats are not allowed."):
            self.assertFalse(blocked(t))
        terms = {r.rule.term for r in self.compiled}
        self.assertFalse(terms & {"kill", "death"})
        # relaxat: niciun termen vulgar nu mai e in lista activa pentru 16+
        self.assertEqual(
            [r for r in self.compiled if r.rule.category != "profanity" and r.rule.term in ("fuck", "shit", "kill", "death")], [])


class TierVisibility(unittest.TestCase):
    def setUp(self):
        self.compiled = asyncio.run(cf.RuleStore(None).get_compiled())

    def test_variants_per_sender_tier(self):
        for tier in (CP.TIER_16_17, CP.TIER_16_PLUS_DECLARED, CP.ADULT):
            safe, relaxed = CM.build_variants("oh shit", self.compiled, tier)
            self.assertEqual((safe, relaxed), ("oh ####", "oh shit"))
        for tier in (CP.TIER_UNDER_16, "under_18", None, "garbage"):
            self.assertEqual(CM.build_variants("oh shit", self.compiled, tier), ("oh ####", None))

    def test_pick_text(self):
        pick = lambda s, v: CM.pick_text(sender_tier=s, viewer_tier=v, safe="oh ####", relaxed="oh shit")  # noqa: E731
        self.assertEqual(pick(CP.TIER_16_17, CP.TIER_16_PLUS_DECLARED), "oh shit")
        self.assertEqual(pick(CP.ADULT, CP.TIER_16_17), "oh shit")
        self.assertEqual(pick(CP.TIER_16_17, CP.TIER_UNDER_16), "oh ####")      # spectator sub 16: filtrat
        self.assertEqual(pick(CP.TIER_UNDER_16, CP.TIER_16_17), "oh ####")      # autor sub 16: filtrat si pentru 16+
        self.assertEqual(pick(CP.TIER_16_17, None), "oh ####")                  # necunoscut => fail-safe
        self.assertEqual(CM.pick_text(sender_tier=CP.TIER_16_17, viewer_tier=CP.TIER_16_17, safe="x", relaxed=None), "x")


# ------------------------------------------------------------------------------------------------ chat din joc
class TierWorld(TC.World):
    """Varsta = TREAPTA (ca realtime.chat_recipient_ages / chat_user_state)."""

    async def user_state(self, uid):
        if uid not in self.age:
            return None
        return {"age_category": self.age[uid], "contact_tier": self.age[uid], "chat_muted_until": self.muted.get(uid)}

    async def recipient_ages(self, ids):
        return {i: self.age.get(i) for i in ids}


class Sink:
    def __init__(self):
        self.calls = []

    async def __call__(self, uid, surface, verdict):
        self.calls.append((uid, surface, verdict.severity))
        return TE.Escalation(TE.LEVEL_WARNING, len(self.calls))


def game_setup(*specs, sink=None):
    w = TierWorld()
    members = []
    for uid, tier in specs:
        w.age[uid] = tier
        members.append(TC.Member(uid, adult=(tier == CP.ADULT)))
    compiled = cf.compile_rules(cf.parse_rules(json.load(open(cf.DEFAULT_RULES_PATH, encoding="utf-8"))))

    async def provider():
        return compiled

    d = cc.ChatDispatcher(rules_provider=provider, user_state=w.user_state, recipient_ages=w.recipient_ages,
                          blocked_with=w.blocked_with, report_sink=w.report_sink, publish=w.publish, clock=w.clock,
                          threat_sink=sink)
    return w, d, TC.Room(*members), members


class GameChat(unittest.IsolatedAsyncioTestCase):
    async def say(self, d, room, member, text, cid="c1"):
        member.chat_limiter = cc.ChatLimiter(mono=TC.Clock())
        await d.handle_chat(room, member, {"t": "chat", "text": text, "cid": cid})

    async def test_16plus_swear_freely_with_each_other_and_adults(self):
        _, d, room, (a, b, c, kid) = game_setup(("a", CP.TIER_16_17), ("b", CP.TIER_16_PLUS_DECLARED), ("c", CP.ADULT), ("kid", CP.TIER_UNDER_16))
        await self.say(d, room, a, "fuck, shit, bitch, sugi pula")
        self.assertEqual(b.ws.of("chat")[0]["text"], "fuck, shit, bitch, sugi pula")
        self.assertEqual(c.ws.of("chat")[0]["text"], "fuck, shit, bitch, sugi pula")
        self.assertEqual(a.ws.of("chat")[0]["text"], "fuck, shit, bitch, sugi pula")      # ecoul expeditorului
        self.assertEqual(kid.ws.of("chat")[0]["text"], "#" * len("fuck, shit, bitch, sugi pula"))   # sub 16 (permis de contact_policy) vede varianta FILTRATA (regula "sugi pula" mascheaza tot mesajul)

    async def test_under16_keep_the_old_masking(self):
        _, d, room, (k1, k2, teen) = game_setup(("k1", CP.TIER_UNDER_16), ("k2", CP.TIER_UNDER_16), ("t", CP.TIER_16_17))
        await self.say(d, room, k1, "oh shit")
        self.assertEqual(k2.ws.of("chat")[0]["text"], "oh ####")
        self.assertEqual(teen.ws.of("chat")[0]["text"], "oh ####")     # mesajul unui copil sub 16 ramane filtrat si pentru 16+
        self.assertEqual(k1.ws.of("chat")[0]["text"], "oh ####")
        await self.say(d, room, teen, "oh shit", cid="c2")
        self.assertEqual(k1.ws.of("chat")[-1]["text"], "oh ####")      # sub 16 nu vede injuraturile unui 16+
        self.assertEqual(k2.ws.of("chat")[-1]["text"], "oh ####")

    async def test_16plus_hate_rules_still_apply(self):
        _, d, room, (a, b) = game_setup(("a", CP.TIER_16_17), ("b", CP.TIER_16_17))
        await self.say(d, room, a, "go kill yourself")
        self.assertEqual(set(b.ws.of("chat")[0]["text"]), {"#"})

    async def test_real_threat_is_refused_and_never_delivered_or_buffered(self):
        sink = Sink()
        w, d, room, (a, b) = game_setup(("a", CP.TIER_16_17), ("b", CP.TIER_16_17), sink=sink)
        await self.say(d, room, a, "Te omor mâine.")
        err = a.ws.of("chat_error")[0]
        self.assertEqual((err["code"], err["message"], err["cid"], err["level"]), ("threat_blocked", THREAT_BLOCKED_MESSAGE, "c1", "warning"))
        self.assertEqual(b.ws.of("chat"), [])
        self.assertEqual(a.ws.of("chat"), [])
        self.assertEqual(len(room.chat_buffer), 0)
        self.assertEqual(w.published, [])                      # nici macar spre alte procese (Redis)
        self.assertEqual(sink.calls[0][:2], ("a", "game_chat"))

    async def test_threat_refused_for_every_sender_tier(self):
        for tier in (CP.TIER_UNDER_16, CP.TIER_16_17, CP.TIER_16_PLUS_DECLARED, CP.ADULT):
            _, d, room, (a, b) = game_setup(("a", tier), ("b", tier))
            await self.say(d, room, a, "o sa te omor")
            self.assertEqual(a.ws.of("chat_error")[0]["code"], "threat_blocked", tier)
            self.assertEqual(b.ws.of("chat"), [], tier)

    async def test_game_talk_and_jokes_pass(self):
        _, d, room, (a, b) = game_setup(("a", CP.TIER_16_17), ("b", CP.TIER_16_17))
        for i, t in enumerate(("Te omor în jocul ăsta.", "I killed the boss.", "Death threats are not allowed.", "Ești prost 😂", "Fuck, am pierdut jocul.")):
            await self.say(d, room, a, t, cid=f"c{i}")
        self.assertEqual([m["text"] for m in b.ws.of("chat")],
                         ["Te omor în jocul ăsta.", "I killed the boss.", "Death threats are not allowed.", "Ești prost 😂", "Fuck, am pierdut jocul."])
        self.assertEqual(a.ws.of("chat_error"), [])

    async def test_escalation_failure_does_not_unblock(self):
        async def broken(*a):
            raise RuntimeError("db down")
        _, d, room, (a, b) = game_setup(("a", CP.TIER_16_17), ("b", CP.TIER_16_17), sink=broken)
        await self.say(d, room, a, "te omor")
        self.assertEqual(a.ws.of("chat_error")[0]["code"], "threat_blocked")
        self.assertEqual(b.ws.of("chat"), [])

    async def test_detector_crash_fails_closed(self):
        _, d, room, (a, b) = game_setup(("a", CP.TIER_16_17), ("b", CP.TIER_16_17))
        with mock.patch.object(CM, "assess", side_effect=RuntimeError("boom")):
            await self.say(d, room, a, "salut")
        self.assertEqual(a.ws.of("chat_error")[0]["code"], "unavailable")
        self.assertEqual(b.ws.of("chat"), [])

    async def test_cross_process_relay_keeps_relaxed_text_only_between_16plus(self):
        w, d, room, (a, b, kid) = game_setup(("a", CP.TIER_16_17), ("b", CP.TIER_16_17), ("kid", CP.TIER_UNDER_16))
        await self.say(d, room, a, "oh shit")
        payload = w.published[0][1]
        self.assertEqual((payload["safe"], payload["relaxed"], payload["raw"]), ("oh ####", "oh shit", None))
        # alt proces: acelasi payload, alta camera
        w2, d2, room2, (b2, kid2) = game_setup(("b", CP.TIER_16_17), ("kid", CP.TIER_UNDER_16))
        await d2.relay_remote(room2, payload)
        self.assertEqual(b2.ws.of("chat")[0]["text"], "oh shit")
        self.assertEqual(kid2.ws.of("chat")[0]["text"], "oh ####")   # spectatorul sub 16 primeste varianta filtrata
        # un payload fals ("relaxed" pretins pentru autor sub 16) nu se relaxeaza
        fake = {**payload, "tier": CP.TIER_UNDER_16, "id": "zzz"}
        await d2.relay_remote(room2, fake)
        self.assertEqual(b2.ws.of("chat")[-1]["text"], "oh ####")

    async def test_history_on_join_uses_viewer_tier(self):
        w, d, room, (a,) = game_setup(("a", CP.TIER_16_17))
        await self.say(d, room, a, "oh shit")
        w.age.update({"late": CP.TIER_16_17, "young": CP.TIER_UNDER_16})
        late, young = TC.Member("late"), TC.Member("young")
        await d.on_join(room, late)
        await d.on_join(room, young)
        self.assertEqual(late.ws.of("chat_history")[0]["messages"][0]["text"], "oh shit")
        self.assertEqual(young.ws.of("chat_history")[0]["messages"][0]["text"], "oh ####")


class StateAnim(unittest.TestCase):
    def test_anim_threat_is_dropped_but_state_kept(self):
        out = RV.clean_state_technical({"x": 1, "y": 2, "anim": "te omor maine"})
        self.assertEqual(out, {"x": 1, "y": 2})
        self.assertEqual(RV.clean_state_technical({"x": 1, "anim": "jump"})["anim"], "jump")


# ------------------------------------------------------------------------------------------------ escalare
class MemoryDb:
    def __init__(self):
        self.db = FDB.FakeDB()

    def __getattr__(self, n):
        return getattr(self.db, n)


class Escalation(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.db = FDB.FakeDB()
        self.db.users.docs.append({"user_id": "u1", "username": "u1"})
        self.now = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)
        self.ledger = TE.ThreatLedger(self.db, clock=lambda: self.now)
        self.direct = assess("te omor")
        self.credible = assess("Te omor mâine.")

    async def test_first_two_blocks_only_warn_third_mutes_and_flags_review(self):
        e1 = await self.ledger.record("u1", "dm", self.direct)
        e2 = await self.ledger.record("u1", "dm", self.direct)
        self.assertEqual((e1.level, e2.level), (TE.LEVEL_WARNING, TE.LEVEL_FINAL_WARNING))
        self.assertIsNone(e1.muted_until)
        self.assertIsNone((await self.db.users.find_one({"user_id": "u1"})).get("chat_muted_until"))
        e3 = await self.ledger.record("u1", "game_chat", self.direct)
        self.assertEqual((e3.level, e3.needs_review, e3.strikes), (TE.LEVEL_MUTED, True, 3))
        user = await self.db.users.find_one({"user_id": "u1"})
        self.assertEqual(user["chat_muted_until"], self.now + TE.MUTE_ON_REPEAT)
        # NU exista suspendare/ban automat al contului
        for k in ("moderation_suspended_until", "banned", "suspended", "deleted"):
            self.assertNotIn(k, user)
        audit = [d for d in self.db.moderation_audit_log.docs if d["event_type"] == "chat_threat_escalated"]
        self.assertEqual(len(audit), 1)
        self.assertEqual(audit[0]["outcome"], "needs_review")

    async def test_credible_threat_mutes_immediately_for_24h(self):
        e = await self.ledger.record("u1", "dm", self.credible)
        self.assertEqual(e.level, TE.LEVEL_MUTED)
        self.assertEqual(e.muted_until, self.now + TE.MUTE_ON_CREDIBLE)

    async def test_existing_longer_mute_is_not_shortened(self):
        longer = self.now + timedelta(days=7)
        self.db.users.docs[0]["chat_muted_until"] = longer
        e = await self.ledger.record("u1", "dm", self.credible)
        self.assertEqual(e.muted_until, longer)

    async def test_old_strikes_expire(self):
        await self.ledger.record("u1", "dm", self.direct)
        await self.ledger.record("u1", "dm", self.direct)
        self.now += timedelta(days=31)
        e = await self.ledger.record("u1", "dm", self.direct)
        self.assertEqual((e.level, e.strikes), (TE.LEVEL_WARNING, 1))

    async def test_message_text_is_never_stored(self):
        await self.ledger.record("u1", "dm", assess("Te omor mâine, Andrei"))
        dump = json.dumps(self.db.chat_threat_events.docs, default=str)
        self.assertNotIn("omor", dump)
        self.assertNotIn("Andrei", dump)

    async def test_ambiguous_messages_are_not_punished_because_they_are_not_blocked(self):
        v = assess("kill him!")
        self.assertFalse(v.blocked)


# ------------------------------------------------------------------------------------------------ grupuri (rute reale)
class GroupThreats(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        import pymongo.errors  # noqa: F401
        patcher = mock.patch.object(FDB, "DuplicateKeyError", __import__("pymongo.errors", fromlist=["DuplicateKeyError"]).DuplicateKeyError)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.env = Env()
        for uid, cat in (("teen1", "under_18"), ("teen2", "under_18"), ("adult1", "adult_18"), ("kid1", "under_16"), ("kid2", "under_16")):
            self.env.add_user(uid)                          # cont 16-17 verificat (AGE.set "under_18"), NU "sub 16" (Env._set il mapa pe sub 16)
            AGE.set(self.env.db.users.docs[-1], cat)

    async def refused(self, coro):
        with self.assertRaises(HTTPException) as cm:
            await coro
        self.assertEqual(cm.exception.status_code, 422)
        self.assertEqual(cm.exception.detail["code"], "threat_blocked")
        self.assertEqual(cm.exception.detail["message"], THREAT_BLOCKED_MESSAGE)
        return cm.exception

    async def test_16plus_swear_in_groups_and_see_it_unmasked(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "teen2")
        await self.env.join(gid, "adult1")
        sent = await self.env.send(gid, "teen1", "fuck, shit, sugi pula")
        self.assertEqual(sent["message"]["text"], "fuck, shit, sugi pula")
        self.assertEqual([m["text"] for m in await self.env.read(gid, "teen2")], ["fuck, shit, sugi pula"])
        self.assertEqual([m["text"] for m in await self.env.read(gid, "adult1")], ["fuck, shit, sugi pula"])

    async def test_under16_group_keeps_masking(self):
        gid = await self.env.create("kid1")
        await self.env.join(gid, "kid2")
        sent = await self.env.send(gid, "kid1", "oh shit")
        self.assertEqual(sent["message"]["text"], "oh ####")
        self.assertEqual([m["text"] for m in await self.env.read(gid, "kid2")], ["oh ####"])

    async def test_threat_is_refused_in_group_chat_and_not_stored(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "teen2")
        await self.refused(self.env.send(gid, "teen1", "Știu unde locuiești și o să te rănesc."))
        self.assertEqual(self.env.db.group_chat_messages.docs, [])
        self.assertEqual(await self.env.read(gid, "teen2"), [])

    async def test_games_jokes_and_discussions_pass_in_groups(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "teen2")
        for t in ("Te omor în jocul ăsta.", "I killed the boss.", "Death threats are not allowed.", "Ești prost 😂"):
            await self.env.send(gid, "teen1", t)
        self.assertEqual(len(await self.env.read(gid, "teen2")), 4)

    async def test_old_stored_threat_is_hidden_on_read(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "teen2")
        await self.env.send(gid, "teen1", "salut")
        self.env.db.group_chat_messages.docs.append({
            "message_id": "legacy1", "group_id": gid, "user_id": "teen1", "username": "teen1", "text": "te omor maine",
            "sender_adult": False, "sender_age_category": "16_17", "created_at": datetime.now(timezone.utc)})
        self.assertEqual([m["text"] for m in await self.env.read(gid, "teen2")], ["salut"])

    async def test_threat_in_group_name_and_description_is_refused(self):
        await self.refused(self.env.ep("POST", "")(body=GR.CreateGroupBody(name="Te omor maine", description="te omor"), current=self.env.user("teen1")))
        gid = await self.env.create("teen1")
        await self.refused(self.env.ep("PATCH", "/{group_id}")(group_id=gid, body=GR.UpdateGroupBody(description="o sa te omor"), current=self.env.user("teen1")))
        ok = await self.env.ep("PATCH", "/{group_id}")(group_id=gid, body=GR.UpdateGroupBody(description="Fuck, cel mai bun grup"), current=self.env.user("teen1"))
        self.assertEqual(ok["group"]["description"], "Fuck, cel mai bun grup")

    async def test_third_threat_mutes_the_sender_in_groups_too(self):
        gid = await self.env.create("teen1")
        await self.env.join(gid, "teen2")
        for _ in range(3):
            await self.refused(self.env.send(gid, "teen1", "te omor"))
        user = next(u for u in self.env.db.users.docs if u["user_id"] == "teen1")
        self.assertIn("chat_muted_until", user)
        with self.assertRaises(HTTPException) as cm:
            await self.env.send(gid, "teen1", "salut")
        self.assertEqual(cm.exception.status_code, 403)


class ServerEnforced(unittest.TestCase):
    def test_every_social_send_path_calls_the_server_side_gate(self):
        import inspect
        from astran_sandbox import dm_core
        self.assertIn("CM.check_outgoing", inspect.getsource(cc.ChatDispatcher.handle_chat))
        self.assertIn("CM.check_outgoing", inspect.getsource(dm_core.DmService.send))
        src = inspect.getsource(GR.make_group_router)
        self.assertEqual(src.count("reject_threat("), 4)   # definitie + chat + create + update
        self.assertIn("_anim_ok", inspect.getsource(RV.clean_state_technical))

    def test_client_cannot_choose_tier_or_variant(self):
        import inspect
        src = inspect.getsource(cc.ChatDispatcher.handle_chat)
        self.assertNotIn('msg.get("relaxed")', src)
        self.assertNotIn('msg.get("tier")', src)


if __name__ == "__main__":
    unittest.main()
