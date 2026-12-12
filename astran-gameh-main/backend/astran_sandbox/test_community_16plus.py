"""Teste Community 16+ (nivelul de joc `16_plus`), pe codul REAL, fara FastAPI/Mongo (FakeDB).

    cd backend && python -m unittest astran_sandbox.test_community_16plus -v

Scenariile 1-10 din specificatie sunt marcate `S1`..`S10`. Restul: bani cu parola, vizibilitate, repetare, regresii.
"""
from __future__ import annotations

import asyncio
import unittest

from astran_sandbox import account_reauth as REAUTH
from astran_sandbox import age_entitlement_service as ENT
from astran_sandbox import age_guard as AG
from astran_sandbox import age_policy as AP
from astran_sandbox import content_policy as CP
from astran_sandbox import contact_policy
from astran_sandbox.test_age_entitlements import adult, declared, verified_teen
from astran_sandbox.test_age_system import setUpModule, tearDownModule  # noqa: F401  (cheie de criptare pentru DOB)
from astran_sandbox.test_support_fakedb import FakeDB


def run(coro):
    return asyncio.run(coro)


def game(tier, **kw):
    return {"game_id": "g1", "owner_id": "o", "title": "t", "age_category": tier, "is_public": True, **kw}


def raises_denied(fn, *a, **k):
    try:
        fn(*a, **k)
    except AG.AdultAccessDenied as e:
        return e
    return None


class S1_to_S6_Access(unittest.TestCase):
    def test_S1_age_15_cannot_enter_16plus(self):
        u = declared(15)
        self.assertFalse(AP.can_access_16plus_content(u))
        self.assertEqual(AP.visible_game_tiers(u), (AP.CAT_MINOR,))
        self.assertIsNotNone(raises_denied(AG.check_game_access, game("16_plus"), u))
        self.assertIsNotNone(raises_denied(AG.check_publish_tier, u, "16_plus"))
        self.assertFalse(AG.can_view_game(game("16_plus"), u))

    def test_S1b_age_15_even_with_a_forged_category_in_the_document(self):
        u = {**declared(15), "age_category": "adult_18"}
        self.assertFalse(AP.can_access_16plus_content(u))
        self.assertFalse(AP.can_access_adult_content(u))

    def test_S2_age_16_verified_can_enter_16plus(self):
        u = verified_teen(age=16)
        self.assertTrue(AP.can_access_16plus_content(u))
        self.assertEqual(AP.visible_game_tiers(u), (AP.CAT_MINOR, AP.CAT_16PLUS))
        self.assertIsNone(raises_denied(AG.check_game_access, game("16_plus"), u))
        self.assertIsNone(raises_denied(AG.check_publish_tier, u, "16_plus"))
        self.assertTrue(ENT.evaluate(u, ENT.F_PUBLISH).allowed)

    def test_S3_age_17_verified_can_enter_16plus_but_not_18plus(self):
        u = verified_teen(age=17)
        self.assertTrue(AP.can_access_16plus_content(u))
        self.assertIsNone(raises_denied(AG.check_game_access, game("16_plus"), u))
        self.assertIsNotNone(raises_denied(AG.check_game_access, game("adult_18"), u))
        self.assertIsNotNone(raises_denied(AG.check_publish_tier, u, "adult_18"))

    def test_S4_age_18_verified_gets_16plus_and_18plus(self):
        u = adult()
        self.assertTrue(AP.can_access_16plus_content(u))
        self.assertEqual(AP.visible_game_tiers(u), AP.GAME_TIERS)
        for tier in AP.GAME_TIERS:
            self.assertIsNone(raises_denied(AG.check_game_access, game(tier), u), tier)
            self.assertIsNone(raises_denied(AG.check_publish_tier, u, tier), tier)

    def test_S5_unverified_does_not_get_more_by_editing_the_frontend(self):
        # varsta declarata (DOB server-side) deschide DOAR vizualizarea/jocul 16+; functiile sociale/publicare cer verificare
        u = declared(17)
        self.assertTrue(AP.can_access_16plus_content(u))
        for f in (ENT.F_FRIENDS, ENT.F_DM, ENT.F_GROUPS, ENT.F_PUBLISH, ENT.F_TRANSFER, ENT.F_REAL_MONEY, ENT.F_ADULT):
            self.assertFalse(ENT.evaluate(u, f).allowed, f)
        # 18+ nu se deschide prin categorie falsificata / atestare nesigilata
        forged = {**u, "age_category": "adult_18", "age_assurance": {"status": "verified", "threshold": 18, "seal": "x" * 64}}
        self.assertFalse(AP.can_access_adult_content(forged))
        self.assertIsNotNone(raises_denied(AG.check_game_access, game("adult_18"), forged))

    def test_S5b_no_date_of_birth_means_no_16plus(self):
        u = {"user_id": "nodob"}
        self.assertFalse(AP.can_access_16plus_content(u))
        e = raises_denied(AG.check_game_access, game("16_plus"), u)
        self.assertIsNotNone(e)

    def test_S6_user_cannot_forge_the_tier_through_the_api(self):
        teen = verified_teen()
        for bad in ("adult_18", "ADULT_18", "16plus", "", None, "admin", 18):
            self.assertIsNotNone(raises_denied(AG.check_publish_tier, teen if bad != "adult_18" else teen, bad), bad)
        # un joc cu nivel necunoscut/lipsa e tratat ca 18+ (fail-closed) la acces
        self.assertIsNotNone(raises_denied(AG.check_game_access, game(None), declared(17)))
        self.assertIsNotNone(raises_denied(AG.check_game_access, game("whatever"), verified_teen()))
        self.assertFalse(AG.can_view_game(game("whatever"), verified_teen()))

    def test_user_category_never_becomes_16_plus(self):
        # 16+ e doar nivel de joc: categoria utilizatorului ramane under_18/adult_18 (protectia adult<->minor ramane)
        self.assertEqual(AP.effective_category(verified_teen()), AP.CAT_MINOR)
        self.assertEqual(AP.effective_category(adult()), AP.CAT_ADULT)
        self.assertNotIn(AP.CAT_16PLUS, (AP.CAT_MINOR, AP.CAT_ADULT))

    def test_adult_minor_contact_separation_is_unchanged(self):
        # Community 16+ NU amesteca adultii cu minorii in chat/DM/grupuri: protectia existenta ramane activa
        self.assertFalse(contact_policy.contact_allowed(AP.effective_category(adult()), AP.effective_category(verified_teen())))
        self.assertTrue(contact_policy.contact_allowed(AP.effective_category(verified_teen()), AP.effective_category(verified_teen("t2"))))


class S7_to_S10_Content(unittest.TestCase):
    def setUp(self):
        self.db = FakeDB()
        self.user = verified_teen()
        run(self.db.users.insert_one({"user_id": "teen"}))

    def enforce(self, tier, **fields):
        return run(CP.enforce_publication(self.db, self.user, tier, fields, target_id="g1"))

    def test_S7_pornographic_game_is_rejected(self):
        for f in ({"title": "Hot XXX Adventures", "description": "a game"}, {"title": "Joc", "description": "continut sexual explicit"},
                  {"title": "p0rn quest", "description": "x"}, {"title": "Hentai Tycoon", "description": "x"}):
            with self.assertRaises(CP.ContentRejected) as cm:
                self.enforce("16_plus", **f)
            self.assertIn(CP.C_SEXUAL, cm.exception.verdict.categories)
            self.assertEqual(cm.exception.detail()["code"], "content_policy_violation")

    def test_S8_casino_game_is_rejected(self):
        with self.assertRaises(CP.ContentRejected) as cm:
            self.enforce("16_plus", title="Lucky Casino", description="slots, blackjack and roulette")
        self.assertIn(CP.C_CASINO, cm.exception.verdict.categories)
        with self.assertRaises(CP.ContentRejected) as cm:
            self.enforce("16_plus", title="Pariuri sportive", description="pariaza bani reali, depunere si retragere")
        self.assertIn(CP.C_REAL_GAMBLING, cm.exception.verdict.categories)

    def test_real_money_gambling_is_rejected_on_every_tier_including_18plus(self):
        for tier in AP.GAME_TIERS:
            with self.assertRaises(CP.ContentRejected, msg=tier):
                self.enforce(tier, title="Casino", description="deposit real money and cash out")

    def test_S9_normal_game_is_published(self):
        for f in ({"title": "Space Racer", "description": "Race through space and collect coins."},
                  {"title": "Aventura in padure", "description": "Un joc de explorare cu puzzle-uri."},
                  {"title": "Skin shop", "description": "Buy a skin for 5 eur in the Shop", "script": "print('hi')"}):
            v = self.enforce("16_plus", **f)
            self.assertEqual(v.action, CP.ACTION_ALLOW, f)
            self.assertFalse(v.mature)

    def test_S10_horror_with_fictional_violence_is_not_auto_rejected_on_16plus(self):
        v = self.enforce("16_plus", title="Dark Hallway", description="A horror game with blood, zombies and fictional violence. Strong language.")
        self.assertEqual(v.action, CP.ACTION_ALLOW)
        self.assertTrue(v.mature)

    def test_S10b_horror_on_all_ages_is_moved_to_16plus_not_banned_and_gets_no_strike(self):
        with self.assertRaises(CP.ContentRejected) as cm:
            self.enforce("under_18", title="Dark Hallway", description="A horror game with blood and zombies.")
        self.assertEqual(cm.exception.verdict.categories, [CP.C_MATURE_TIER])
        self.assertEqual(cm.exception.verdict.needs_tier, AP.CAT_16PLUS)
        self.assertEqual(run(self.db.content_policy_strikes.count_documents({})), 0)

    def test_sexualisation_of_minors_is_rejected_on_every_tier_even_in_scripts(self):
        for tier in AP.GAME_TIERS:
            for fld in ("description", "script"):
                with self.assertRaises(CP.ContentRejected, msg=(tier, fld)) as cm:
                    self.enforce(tier, title="x", **{fld: "porn with a child"})
                self.assertIn(CP.C_CHILD, cm.exception.verdict.categories)

    def test_malware_is_rejected_in_text_and_goes_to_review_in_scripts(self):
        with self.assertRaises(CP.ContentRejected):
            self.enforce("16_plus", title="Free robux", description="a keylogger that steals passwords")
        v = self.enforce("16_plus", title="Racer", description="fun", script="-- keylogger test")
        self.assertEqual(v.action, CP.ACTION_REVIEW)
        self.assertEqual(v.categories, [CP.C_MALWARE])

    def test_review_verdict_opens_a_case_for_a_human_moderator(self):
        run(self.db.games.insert_one({"game_id": "g1", "owner_id": "teen", "title": "Racer", "description": "fun", "age_category": "16_plus"}))
        v = self.enforce("16_plus", title="Racer", description="fun", script="-- keylogger test")
        out = run(CP.open_review_case(self.db, v, target_type="game", target_id="g1"))
        self.assertEqual(out["status"], "pending")
        rep = run(self.db.reports.find_one({"report_id": out["report_id"]}))
        self.assertTrue(rep["automated_detection"])
        self.assertEqual(rep["target_id"], "g1")
        self.assertIsNone(run(CP.open_review_case(self.db, CP.Verdict(), target_type="game", target_id="g1")))

    def test_rejection_is_audited_without_the_trigger_word(self):
        with self.assertRaises(CP.ContentRejected):
            self.enforce("16_plus", title="Hot XXX", description="x")
        rows = run(self.db.moderation_audit_log.find({}, {"_id": 0}).to_list(10))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["event_type"], "auto_content_rejected")
        self.assertEqual(rows[0]["details"]["categories"], [CP.C_SEXUAL])
        self.assertNotIn("xxx", str(rows[0]).lower())

    def test_user_facing_detail_has_category_but_not_the_matched_word(self):
        with self.assertRaises(CP.ContentRejected) as cm:
            self.enforce("16_plus", title="Hot XXX", description="x")
        self.assertNotIn("xxx", str(cm.exception.detail()).lower())

    def test_repeat_offender_gets_a_case_for_a_moderator_not_an_automatic_suspension(self):
        run(self.db.users.insert_one({"user_id": "teen"}))
        for _ in range(3):
            with self.assertRaises(CP.ContentRejected):
                self.enforce("16_plus", title="Hot XXX", description="x")
        cases = run(self.db.reports.find({"target_type": "user", "target_id": "teen"}, {"_id": 0}).to_list(10))
        self.assertEqual(len(cases), 1)
        self.assertTrue(cases[0]["automated_detection"])
        u = run(self.db.users.find_one({"user_id": "teen"}))
        self.assertFalse(u.get("moderation_suspended"))
        with self.assertRaises(CP.ContentRejected):                  # a 4-a respingere nu redeschide cazul in aceeasi fereastra
            self.enforce("16_plus", title="Hot XXX", description="x")
        self.assertEqual(len(run(self.db.reports.find({"target_type": "user"}, {"_id": 0}).to_list(10))), 1)

    def test_death_threat_detector_for_chat(self):
        for t in ("o să te omor", "I will kill you", "te ucid", "you are going to die tonight"):
            self.assertTrue(CP.detect_death_threat(t), t)
        for t in ("ești prost", "damn it", "that was a killer game", "I love this game"):
            self.assertFalse(CP.detect_death_threat(t), t)

    def test_image_scanner_hook_only_acts_when_registered(self):
        v = CP.evaluate_publication("16_plus", {"title": "ok", "thumbnail_url": "https://x/y.png"})
        self.assertEqual(v.action, CP.ACTION_ALLOW)
        CP.register_image_scanner(lambda url: [CP.C_SEXUAL])
        try:
            v = CP.evaluate_publication("16_plus", {"title": "ok", "thumbnail_url": "https://x/y.png"})
            self.assertTrue(v.rejected)
        finally:
            CP.register_image_scanner(None)

    def test_unknown_tier_is_judged_as_the_strictest(self):
        v = CP.evaluate_publication("weird", {"title": "Hot XXX"})
        self.assertTrue(v.rejected)


class Money_password(unittest.TestCase):
    def setUp(self):
        async def fake_verify(pw, h):
            return h == "hash:" + pw
        REAUTH.set_verifier(fake_verify)
        REAUTH.reset_limiter()
        self.teen = {**verified_teen(), "password_hash": "hash:secret"}
        self.adult = {**adult(), "password_hash": "hash:secret"}

    def tearDown(self):
        REAUTH.set_verifier(None)

    def req(self, user, feature, pw=None):
        try:
            run(REAUTH.require(user, feature, pw))
            return None
        except Exception as e:  # noqa: BLE001
            return getattr(e, "detail", None) or str(e)

    def test_16_17_verified_needs_the_account_password_for_transfer_and_purchases(self):
        for f in (ENT.F_TRANSFER, ENT.F_SHOP_PURCHASE, ENT.F_REAL_MONEY):
            self.assertEqual(self.req(self.teen, f)["code"], "account_password_required", f)
            self.assertEqual(self.req(self.teen, f, "wrong")["code"], "account_password_incorrect", f)
            self.assertIsNone(self.req(self.teen, f, "secret"), f)

    def test_adult_verified_does_not_need_the_password(self):
        for f in (ENT.F_TRANSFER, ENT.F_SHOP_PURCHASE, ENT.F_REAL_MONEY):
            self.assertIsNone(self.req(self.adult, f), f)

    def test_account_without_password_cannot_skip_the_check(self):
        t = {**self.teen}
        t.pop("password_hash")
        self.assertEqual(self.req(t, ENT.F_TRANSFER, "anything")["code"], "account_password_not_set")

    def test_under_16_with_parental_consent_and_unverified_still_cannot_transfer(self):
        self.assertFalse(ENT.evaluate(declared(17), ENT.F_TRANSFER).allowed)
        self.assertFalse(ENT.evaluate(declared(12), ENT.F_TRANSFER).allowed)

    def test_missing_verifier_fails_closed(self):
        REAUTH.set_verifier(None)
        self.assertEqual(self.req(self.teen, ENT.F_TRANSFER, "secret")["code"], "account_password_unavailable")

    def test_password_guessing_is_rate_limited(self):
        codes = [self.req(self.teen, ENT.F_TRANSFER, f"g{i}") for i in range(25)]
        self.assertTrue(any(isinstance(c, dict) and c.get("code") == "too_many_attempts" for c in codes))

    def test_transfers_stay_inside_the_same_cohort(self):
        t2 = {**verified_teen("teen2"), "password_hash": "x"}
        a2 = {**adult("adult2"), "password_hash": "x"}
        self.assertTrue(ENT.transfer_allowed(self.teen, t2).allowed)           # minor verificat -> minor verificat
        self.assertTrue(ENT.transfer_allowed(self.adult, a2).allowed)          # adult -> adult
        self.assertFalse(ENT.transfer_allowed(self.teen, a2).allowed)          # minor -> adult: NU
        self.assertFalse(ENT.transfer_allowed(self.adult, t2).allowed)         # adult -> minor: NU
        self.assertFalse(ENT.transfer_allowed(self.teen, declared(17, "u")).allowed)       # destinatar neverificat
        self.assertFalse(ENT.transfer_allowed(self.teen, t2, recipient_suspended=True).allowed)
        self.assertTrue(ENT.transfer_allowed(self.teen, t2).needs_password)
        self.assertFalse(ENT.transfer_allowed(self.adult, a2).needs_password)

    def test_real_money_parental_switch_still_works_when_enabled(self):
        import os
        os.environ["ASTRAN_MINOR_REAL_MONEY_REQUIRES_PARENT"] = "1"
        try:
            self.assertFalse(ENT.evaluate(self.teen, ENT.F_REAL_MONEY).allowed)
        finally:
            os.environ.pop("ASTRAN_MINOR_REAL_MONEY_REQUIRES_PARENT", None)


class Visibility_and_regressions(unittest.TestCase):
    def test_discover_filter_per_account(self):
        self.assertEqual(AP.visible_game_tiers(declared(12)), (AP.CAT_MINOR,))
        self.assertEqual(AP.visible_game_tiers(declared(15)), (AP.CAT_MINOR,))
        self.assertEqual(AP.visible_game_tiers({"user_id": "x"}), (AP.CAT_MINOR,))
        self.assertEqual(AP.visible_game_tiers(declared(17)), (AP.CAT_MINOR, AP.CAT_16PLUS))
        self.assertEqual(AP.visible_game_tiers(declared(30)), (AP.CAT_MINOR, AP.CAT_16PLUS))   # 18+ declarat, neverificat: nu vede 18+
        self.assertEqual(AP.visible_game_tiers(adult()), AP.GAME_TIERS)

    def test_16plus_games_play_with_18plus_players_and_are_hidden_from_under_16(self):
        g = game("16_plus")
        self.assertTrue(AG.can_view_game(g, adult()))
        self.assertTrue(AG.can_view_game(g, verified_teen()))
        self.assertFalse(AG.can_view_game(g, declared(14)))

    def test_all_ages_and_adult_games_behave_as_before(self):
        self.assertTrue(AG.can_view_game(game("under_18"), declared(12)))
        self.assertFalse(AG.can_view_game(game("adult_18"), verified_teen()))
        self.assertTrue(AG.can_view_game(game("adult_18"), adult()))

    def test_owner_can_always_author_their_own_16plus_game_only_if_still_allowed(self):
        # un owner ale carui date s-au schimbat (sub 16) NU mai poate deschide jocul 16+ nici ca proprietar de continut doar vizualizat
        self.assertIsNotNone(raises_denied(AG.check_game_access, game("16_plus"), declared(14)))


if __name__ == "__main__":
    unittest.main()
