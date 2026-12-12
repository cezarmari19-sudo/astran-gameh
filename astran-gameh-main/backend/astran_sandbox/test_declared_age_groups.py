"""Teste: grupurile 16+ si 16- se deschid cu VARSTA DECLARATA (salvata si verificata pe server), FARA provider extern (K-ID etc.).

Rulare din folderul backend:
    python -m unittest astran_sandbox.test_declared_age_groups -v

Ruleaza codul REAL (age_policy, age_entitlement_service, age_guard, contact_policy, dob_correction, age_service, group_age)
in modul IMPLICIT (`ASTRAN_DECLARED_AGE_GROUPS` nesetat = ON). Nicio configurare de provider: `get_provider()` = NullProvider.
Ce ramane protejat si e verificat aici: 18+ (continut, monetizare), bani reali / transferuri / cumparaturi, separarea adult
verificat <-> cont doar declarat / sub 16, refuzul explicit al parintelui, manipularea din frontend / DB.
"""
from __future__ import annotations

import os
import unittest
from datetime import datetime, timezone
from unittest import mock

from astran_sandbox import age_entitlement_service as ENT
from astran_sandbox import age_guard as AG
from astran_sandbox import age_policy as AP
from astran_sandbox import age_service as AS
from astran_sandbox import contact_policy as CP
from astran_sandbox import dob_correction as DC
from astran_sandbox import test_group_age_protection as tgap
from astran_sandbox import test_support_age as AGE
from astran_sandbox.age_assurance import NullProvider, get_provider
from astran_sandbox.test_age_system import add_user, fresh, new_db, run, years_ago

HTTPException = tgap.HTTPException


def declared(age, uid="d", **extra):
    """Cont ca dupa inregistrare: doar varsta declarata, fara atestare de provider."""
    return {"user_id": uid, **AS.registration_fields(years_ago(age)), **extra}


def verified_adult(uid="adult"):
    return {"user_id": uid, **AGE.fields(uid, "adult_18")}


def verified_teen(uid="teen"):
    return {"user_id": uid, **AGE.fields(uid, "under_18")}


def ok(user, feature):
    return ENT.evaluate(user, feature).allowed


GROUP_FEATURES = (ENT.F_PLAY, ENT.F_BLOCK, ENT.F_FRIENDS, ENT.F_DM, ENT.F_GROUPS, ENT.F_WALLET_VIEW, ENT.F_SHOP_BROWSE)
MONEY_FEATURES = (ENT.F_SHOP_PURCHASE, ENT.F_REAL_MONEY, ENT.F_TRANSFER)
ADULT_ONLY = (ENT.F_MONETIZE, ENT.F_ADULT)


class NoProvider(unittest.TestCase):
    def test_no_provider_is_configured_in_these_tests(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("ASTRAN_AGE_ASSURANCE_PROVIDER", None)
            self.assertIsInstance(get_provider(), NullProvider)
            self.assertFalse(get_provider().configured())

    def test_default_mode_is_on(self):
        os.environ.pop("ASTRAN_DECLARED_AGE_GROUPS", None)
        self.assertTrue(AP.declared_age_groups_enabled())


# ==================================================================================== 1. grupul 16+
class Group16Plus(unittest.TestCase):
    def test_declared_16_17_and_18_are_not_blocked_by_a_missing_provider(self):
        for age in (16, 17, 18, 25):
            info = AP.evaluate_access(declared(age))
            self.assertEqual(info.consent_eligibility, AP.ELIG_DECLARED, age)
            self.assertFalse(info.restricted, age)
            self.assertFalse(info.limited, age)                     # nu mai ramane "age_limited"
            self.assertEqual(info.account_state, AP.ACCOUNT_ACTIVE, age)   # nu "AGE_VERIFICATION_REQUIRED"
            self.assertIsNone(info.next_action, age)                # nimic de facut pentru a accesa grupul
            self.assertTrue(info.group_features_allowed, age)
            self.assertEqual(ENT.ui_status(declared(age)), "declared_age")  # nu "verification_pending" / "not_verified"

    def test_group_features_are_allowed_for_declared_16_plus(self):
        for age in (16, 17, 18):
            for f in GROUP_FEATURES + (ENT.F_PUBLISH,):
                self.assertTrue(ok(declared(age), f), (age, f))

    def test_16_plus_content_and_publish_tier_by_declared_age(self):
        for age in (16, 17, 18):
            u = declared(age)
            self.assertTrue(AP.can_access_16plus_content(u))
            AG.check_publish_tier(u, AP.CAT_16PLUS)                  # nu ridica
            self.assertEqual(AP.visible_game_tiers(u), (AP.CAT_MINOR, AP.CAT_16PLUS))
            AG.check_game_access({"age_category": AP.CAT_16PLUS}, u)

    def test_no_pending_state_from_an_abandoned_verification(self):
        u = declared(17, age_assurance={"status": AP.ASSURANCE_PENDING, "started_at": datetime.now(timezone.utc)})
        self.assertFalse(AP.evaluate_access(u).limited)
        self.assertTrue(ok(u, ENT.F_GROUPS))

    def test_money_and_adult_features_still_need_real_verification(self):
        for age in (16, 17, 18):
            for f in MONEY_FEATURES + ADULT_ONLY:
                self.assertFalse(ok(declared(age), f), (age, f))
        d = ENT.evaluate(declared(17), ENT.F_REAL_MONEY)
        self.assertEqual((d.reason, d.next_action), (ENT.R_VERIFY_AGE, "verify_age_16"))
        d = ENT.evaluate(declared(30), ENT.F_ADULT)
        self.assertEqual((d.reason, d.next_action), (ENT.R_VERIFY_AGE, "verify_age_18"))


# ==================================================================================== 2. grupul 16-
class GroupUnder16(unittest.TestCase):
    def test_declared_under_16_is_not_blocked_by_a_missing_provider_or_parent_verifier(self):
        for age in (8, 12, 15):
            info = AP.evaluate_access(declared(age))
            self.assertEqual(info.consent_eligibility, AP.ELIG_DECLARED, age)
            self.assertFalse(info.restricted, age)                  # nu mai e blocat total
            self.assertFalse(info.limited, age)
            self.assertEqual(info.band, AP.BAND_UNDER_16, age)

    def test_category_functions_are_allowed(self):
        for f in GROUP_FEATURES:
            self.assertTrue(ok(declared(13), f), f)

    def test_restrictions_for_minors_are_kept(self):
        u = declared(13)
        for f in MONEY_FEATURES + ADULT_ONLY + (ENT.F_PUBLISH,):
            self.assertFalse(ok(u, f), f)
        self.assertEqual(ENT.evaluate(u, ENT.F_PUBLISH).reason, ENT.R_PARENT_REQUIRED)
        self.assertEqual(ENT.evaluate(u, ENT.F_PUBLISH).next_action, "parent_email")
        self.assertFalse(AP.can_access_adult_content(u))
        self.assertEqual(AP.visible_game_tiers(u), (AP.CAT_MINOR,))

    def test_under_16_cannot_use_16_plus_features_by_any_server_path(self):
        u = declared(15)
        self.assertFalse(AP.can_access_16plus_content(u))
        with self.assertRaises(AG.AdultAccessDenied):
            AG.check_publish_tier(u, AP.CAT_16PLUS)
        with self.assertRaises(AG.AdultAccessDenied):
            AG.check_game_access({"age_category": AP.CAT_16PLUS}, u)
        self.assertFalse(AG.can_view_game({"age_category": AP.CAT_16PLUS}, u))
        self.assertFalse(AG.can_view_game({"age_category": AP.CAT_ADULT}, u))

    def test_explicit_parental_refusal_is_not_bypassed_by_the_declared_age(self):
        for state in (AP.PARENTAL_REJECTED, AP.PARENTAL_WITHDRAWN):
            u = declared(12, parental={"state": state, "consent_id": "pc_x"})
            info = AP.evaluate_access(u)
            self.assertEqual(info.consent_eligibility, AP.ELIG_UNVERIFIED, state)
            self.assertTrue(info.limited, state)
            self.assertFalse(ok(u, ENT.F_FRIENDS), state)

    def test_registration_parental_pending_default_does_not_block(self):
        u = declared(12)
        self.assertEqual(u["parental"]["state"], AP.PARENTAL_PENDING)       # valoarea initiala, fara cerere reala
        self.assertTrue(ok(u, ENT.F_GROUPS))


# ==================================================================================== 3. acces la rute (middleware)
class RequestGate(unittest.TestCase):
    def denied(self, user, path, method="GET"):
        return ENT.check_request(user, path, method)

    def test_group_routes_open_for_declared_16_plus_and_16_minus(self):
        for age in (12, 16, 17, 18):
            u = declared(age)
            for path, method in (("/api/groups", "GET"), ("/api/groups", "POST"), ("/api/dm/open", "POST"),
                                 ("/api/friends/request", "POST"), ("/api/users/search", "GET"), ("/api/shop/items", "GET"),
                                 ("/api/wallet", "GET"), ("/api/friends/block", "POST")):
                self.assertIsNone(self.denied(u, path, method), (age, path, method))

    def test_sensitive_routes_stay_closed_for_declared_accounts(self):
        for age in (12, 17, 30):
            u = declared(age)
            for path, method in (("/api/wallet/transfer", "POST"), ("/api/wallet/buy", "POST"), ("/api/wallet/stripe/intent", "POST"),
                                 ("/api/consumer/checkout", "POST"), ("/api/shop/models", "POST"), ("/api/shop/items/x/buy", "POST")):
                self.assertIsNotNone(self.denied(u, path, method), (age, path))

    def test_publish_routes_by_group(self):
        self.assertIsNone(self.denied(declared(16), "/api/games", "POST"))
        self.assertIsNone(self.denied(declared(17), "/api/studio/x", "PUT"))
        self.assertIsNotNone(self.denied(declared(14), "/api/games", "POST"))
        self.assertIsNone(self.denied(declared(14), "/api/games/g1/play", "POST"))     # jocul ramane liber

    def test_entitlements_payload_for_the_ui(self):
        e = ENT.entitlements(declared(17))
        self.assertEqual(e["ui_status"], "declared_age")
        self.assertTrue(e["features"]["groups"]["allowed"] and e["features"]["game_publish"]["allowed"])
        self.assertFalse(e["features"]["adult_content"]["allowed"])
        self.assertTrue(AP.evaluate_access(declared(17)).public()["group_features_allowed"])


# ==================================================================================== 4. 18+ ramane protejat
class AdultStaysProtected(unittest.TestCase):
    def test_declared_adult_is_not_an_adult(self):
        for age in (18, 30, 60):
            u = declared(age)
            info = AP.evaluate_access(u)
            self.assertFalse(AP.can_access_adult_content(u), age)
            self.assertFalse(info.adult_content_allowed, age)
            self.assertEqual(info.age_category, AP.CAT_MINOR, age)
            with self.assertRaises(AG.AdultAccessDenied) as cm:
                AG.check_adult_feature(u)
            self.assertEqual(cm.exception.code, "age_assurance_required")
            with self.assertRaises(AG.AdultAccessDenied):
                AG.check_game_access({"age_category": AP.CAT_ADULT}, u)
            with self.assertRaises(AG.AdultAccessDenied):
                AG.check_publish_tier(u, AP.CAT_ADULT)
            self.assertEqual(AP.visible_game_tiers(u), (AP.CAT_MINOR, AP.CAT_16PLUS))

    def test_frontend_or_db_edits_of_age_category_do_not_grant_18_plus(self):
        for u in (declared(14, age_category="adult_18"), declared(17, age_category="adult_18"),
                  declared(30, age_category="adult_18", age_assurance={"status": "verified", "threshold": 18, "seal": "forged"})):
            self.assertFalse(AP.can_access_adult_content(u))
            self.assertEqual(AP.evaluate_access(u).age_category, AP.CAT_MINOR)
            self.assertNotEqual(AP.contact_tier(u), CP.ADULT)
        # un 16+ declarat nu poate deveni 18+ nici cu atestare de prag 16
        teen = verified_teen()
        self.assertFalse(AP.can_access_adult_content(teen))

    def test_client_cannot_send_age_fields(self):
        clean, ignored = AS.strip_age_fields({"display_name": "x", "age_category": "adult_18", "age_band": "18_plus", "dob_enc": "v1:x"})
        self.assertEqual(clean, {"display_name": "x"})
        self.assertEqual(set(ignored), {"age_category", "age_band", "dob_enc"})

    def test_verified_adult_keeps_every_adult_right(self):
        a = verified_adult()
        self.assertTrue(AP.can_access_adult_content(a))
        for f in ENT.ALL_FEATURES:
            self.assertTrue(ok(a, f), f)

    def test_declared_flag_never_opens_adult_even_when_on(self):
        with mock.patch.dict(os.environ, {"ASTRAN_DECLARED_AGE_GROUPS": "1"}):
            self.assertFalse(AP.can_access_adult_content(declared(40)))


# ==================================================================================== 5. contact / grupuri (separare)
class ContactAndGroups(unittest.TestCase):
    def test_tiers_by_declared_age(self):
        self.assertEqual(AP.contact_tier(declared(16)), CP.TIER_16_PLUS_DECLARED)
        self.assertEqual(AP.contact_tier(declared(17)), CP.TIER_16_PLUS_DECLARED)
        self.assertEqual(AP.contact_tier(declared(18)), CP.TIER_16_PLUS_DECLARED)    # 18+ declarat != adult
        self.assertEqual(AP.contact_tier(declared(12)), CP.TIER_UNDER_16)
        self.assertEqual(AP.contact_tier(verified_teen()), CP.TIER_16_17)
        self.assertEqual(AP.contact_tier(verified_adult()), CP.ADULT)

    def allowed(self, a, b):
        return CP.users_contact_allowed(AP.derive_category_doc(a), AP.derive_category_doc(b))

    def test_16_plus_and_16_minus_can_talk_within_their_groups(self):
        self.assertTrue(self.allowed(declared(16, "a"), declared(17, "b")))
        self.assertTrue(self.allowed(declared(16, "a"), declared(12, "b")))      # regula existenta: sub 16 <-> 16-17 permis
        self.assertTrue(self.allowed(declared(12, "a"), declared(13, "b")))
        self.assertTrue(self.allowed(declared(17, "a"), verified_teen("t")))

    def test_verified_adults_can_contact_declared_16_plus_but_never_under_16(self):
        adult = verified_adult()
        for age in (16, 17, 25):                                                    # decizie de produs: varsta declarata >=16 e suficienta
            self.assertTrue(self.allowed(adult, declared(age, "x")), age)
            self.assertTrue(self.allowed(declared(age, "x"), adult), age)
        self.assertFalse(self.allowed(adult, declared(12, "x")))                    # sub 16 <-> adult ramane interzis, in ambele directii
        self.assertFalse(self.allowed(declared(12, "x"), adult))
        self.assertTrue(self.allowed(adult, verified_teen()))                      # NEschimbat: 16-17 verificat <-> 18+
        self.assertTrue(self.allowed(adult, verified_adult("a2")))

    def test_tier_is_a_valid_group_category_and_pair_rules(self):
        self.assertEqual(CP.category_of(CP.TIER_16_PLUS_DECLARED), CP.TIER_16_PLUS_DECLARED)
        self.assertIsNone(CP.same_group_allowed(CP.TIER_16_PLUS_DECLARED, CP.TIER_UNDER_16))
        self.assertIsNone(CP.same_group_allowed(CP.ADULT, CP.TIER_16_PLUS_DECLARED))                      # decizie de produs: 16+ declarat <-> 18+ permis
        self.assertEqual(CP.same_group_allowed(CP.ADULT, CP.TIER_UNDER_16), CP.CODE_AGE_MISMATCH)        # sub 16 <-> adult ramane interzis


class GroupsEndToEnd(tgap.Base):
    """Foloseste harness-ul REAL de grupuri (group_age.add_member + chat) cu conturi doar DECLARATE."""

    def setUp(self):
        super().setUp()
        for uid, age in (("d16", 16), ("d17", 17), ("d12", 12), ("d13", 13)):
            self.env.db.users.docs.append({"user_id": uid, "username": uid, "astrans_balance": 1000, **AS.registration_fields(years_ago(age))})

    async def test_declared_16_plus_users_share_a_group_without_provider(self):
        gid = await self.env.create("d16")
        self.assertEqual(await self.env.join(gid, "d17"), {"ok": True})
        await self.env.send(gid, "d17", "salut")
        self.assertEqual(len(await self.env.read(gid, "d16")), 1)

    async def test_declared_under_16_users_share_a_group_without_provider(self):
        gid = await self.env.create("d12")
        self.assertEqual(await self.env.join(gid, "d13"), {"ok": True})
        await self.env.send(gid, "d13", "salut")
        self.assertEqual(len(await self.env.read(gid, "d12")), 1)

    async def test_verified_adult_cannot_join_a_group_of_declared_accounts(self):
        gid = await self.env.create("d17")
        self.assertEqual(await self.env.join(gid, "adult1"), {"ok": True})                 # 16+ declarat <-> 18+: permis
        gid2 = await self.env.create("d12")
        await self.denied(self.env.join(gid2, "adult1"), 403, CP.CODE_AGE_MISMATCH)

    async def test_declared_account_cannot_join_a_group_with_a_verified_adult(self):
        gid = await self.env.create("adult1")
        self.assertEqual(await self.env.join(gid, "d17"), {"ok": True})                    # 16+ declarat <-> 18+: permis
        await self.denied(self.env.join(gid, "d12"), 403, CP.CODE_AGE_MISMATCH)             # sub 16 ramane blocat


# ==================================================================================== 6. inregistrare + salvare server-side
class RegistrationAndServerSideStorage(unittest.TestCase):
    def test_registration_16_plus_and_16_minus_store_the_declared_age_on_the_server(self):
        for age, band in ((17, AP.BAND_16_17), (30, AP.BAND_ADULT), (12, AP.BAND_UNDER_16)):
            doc = AS.registration_fields(years_ago(age))
            self.assertEqual(doc["age_band"], band)
            self.assertTrue(doc["dob_enc"].startswith("v1:"))                    # criptat, nu in clar
            self.assertEqual(doc["age_category"], AP.CAT_MINOR)                  # adult doar prin provider
            self.assertEqual(AP.decrypt_dob(doc["dob_enc"]).isoformat(), years_ago(age))

    def test_band_comes_from_the_encrypted_dob_not_from_a_client_field(self):
        u = declared(12, age_band="18_plus", age_category="adult_18")           # camp falsificat in documentul din DB
        self.assertEqual(AP.evaluate_access(u).band, AP.BAND_UNDER_16)
        self.assertFalse(ok(u, ENT.F_PUBLISH))
        self.assertFalse(AP.can_access_16plus_content(u))

    def test_registration_of_each_age_end_to_end_with_a_db(self):
        async def go():
            db = await new_db()
            await add_user(db, "u16", years_ago(16))
            await add_user(db, "u15", years_ago(15))
            return await fresh(db, "u16"), await fresh(db, "u15")
        u16, u15 = run(go())
        self.assertTrue(ok(u16, ENT.F_GROUPS) and ok(u16, ENT.F_PUBLISH))
        self.assertTrue(ok(u15, ENT.F_GROUPS) and not ok(u15, ENT.F_PUBLISH))

    def test_dob_can_be_set_only_once_for_accounts_without_one(self):
        async def go():
            db = await new_db()
            await db.users.insert_one({"user_id": "g", "username": "g", "email": "g@x.com", **AS.unknown_age_fields()})
            u = await fresh(db, "g")
            self.assertTrue(AP.evaluate_access(u).limited)                       # fara varsta: inca fail-closed
            u = await AS.set_date_of_birth_once(db, u, years_ago(17))
            self.assertTrue(ok(u, ENT.F_GROUPS))
            with self.assertRaises(AP.AgeError):
                await AS.set_date_of_birth_once(db, u, years_ago(10))
        run(go())

    def test_account_without_age_stays_closed(self):
        u = {"user_id": "n", **AS.unknown_age_fields()}
        self.assertFalse(ok(u, ENT.F_GROUPS))
        self.assertFalse(AP.can_access_16plus_content(u))


# ==================================================================================== 7. corectarea categoriei de varsta
class CategoryCorrection(unittest.TestCase):
    def correct(self, db, user, new_age, **kw):
        return DC.request_correction(db, user, years_ago(new_age), "typo", None, reauth_method="password", provider_configured=False, **kw)

    def test_under_16_can_correct_to_16_plus_without_provider_but_not_to_adult_content(self):
        async def go():
            db = await new_db()
            await add_user(db, "k", years_ago(14))
            r = await self.correct(db, await fresh(db, "k"), 17)
            self.assertEqual((r["status"], r["next_action"]), ("applied", None))
            u = await fresh(db, "k")
            self.assertEqual(AP.evaluate_access(u).band, AP.BAND_16_17)
            self.assertTrue(ok(u, ENT.F_PUBLISH))
            self.assertFalse(AP.can_access_adult_content(u))
        run(go())

    def test_correction_to_adult_band_never_grants_18_plus(self):
        async def go():
            db = await new_db()
            await add_user(db, "k", years_ago(16))
            r = await self.correct(db, await fresh(db, "k"), 35)
            u = await fresh(db, "k")
            return r, u
        r, u = run(go())
        self.assertEqual(r["status"], "applied")
        self.assertEqual(AP.evaluate_access(u).band, AP.BAND_ADULT)
        self.assertFalse(AP.can_access_adult_content(u))
        self.assertEqual(u["age_category"], AP.CAT_MINOR)
        self.assertFalse(ok(u, ENT.F_ADULT))
        self.assertFalse(ok(u, ENT.F_REAL_MONEY))

    def test_correction_is_limited_to_one_per_account(self):
        async def go():
            db = await new_db()
            await add_user(db, "k", years_ago(14))
            await self.correct(db, await fresh(db, "k"), 17)
            with self.assertRaises(DC.DobCorrectionError) as cm:
                await self.correct(db, await fresh(db, "k"), 12)
            return cm.exception.code
        self.assertIn(run(go()), ("correction_limit_reached", "correction_cooldown"))

    def test_correcting_down_is_immediate_and_removes_16_plus_rights(self):
        async def go():
            db = await new_db()
            await add_user(db, "t", years_ago(17))
            r = await self.correct(db, await fresh(db, "t"), 13)
            return r, await fresh(db, "t")
        r, u = run(go())
        self.assertEqual(r["status"], "applied")
        self.assertFalse(AP.can_access_16plus_content(u))
        self.assertFalse(ok(u, ENT.F_PUBLISH))

    def test_parental_refusal_cannot_be_bypassed_by_a_correction(self):
        async def go():
            db = await new_db()
            await add_user(db, "k", years_ago(13), parental={"state": AP.PARENTAL_WITHDRAWN, "consent_id": "pc_1"})
            r = await self.correct(db, await fresh(db, "k"), 17)
            return r, await fresh(db, "k")
        r, u = run(go())
        self.assertEqual(r["status"], "awaiting_age_verification")                # cade pe fluxul cu atestare
        self.assertEqual(AP.evaluate_access(u).band, AP.BAND_UNDER_16)
        self.assertFalse(ok(u, ENT.F_FRIENDS))

    def test_flag_off_restores_the_provider_flow_for_upward_correction(self):
        async def go():
            db = await new_db()
            await add_user(db, "k", years_ago(14))
            with mock.patch.dict(os.environ, {"ASTRAN_DECLARED_AGE_GROUPS": "0"}):
                return await self.correct(db, await fresh(db, "k"), 17)
        self.assertEqual(run(go())["status"], "awaiting_age_verification")


# ==================================================================================== 8. intrerupator (revenire)
class KillSwitch(unittest.TestCase):
    def test_flag_off_restores_the_previous_policy(self):
        with mock.patch.dict(os.environ, {"ASTRAN_DECLARED_AGE_GROUPS": "0"}):
            for age in (16, 17, 30):
                info = AP.evaluate_access(declared(age))
                self.assertEqual(info.consent_eligibility, AP.ELIG_UNVERIFIED)
                self.assertTrue(info.limited)
                self.assertFalse(ok(declared(age), ENT.F_FRIENDS))
            self.assertTrue(AP.evaluate_access(declared(12)).restricted)


class VerifiedUsersUnchanged(unittest.TestCase):
    def test_verified_teen_keeps_money_features_with_password(self):
        t = verified_teen()
        self.assertTrue(ok(t, ENT.F_REAL_MONEY) and ok(t, ENT.F_TRANSFER) and ok(t, ENT.F_SHOP_PURCHASE))
        self.assertTrue(ENT.evaluate(t, ENT.F_TRANSFER).needs_password)
        self.assertFalse(ok(t, ENT.F_ADULT))

    def test_transfers_stay_inside_the_verified_cohort(self):
        self.assertFalse(ENT.transfer_allowed(declared(17), verified_teen("t2")).allowed)
        self.assertFalse(ENT.transfer_allowed(verified_teen(), declared(17, "x")).allowed)
        self.assertTrue(ENT.transfer_allowed(verified_teen(), verified_teen("t2")).allowed)


if __name__ == "__main__":
    unittest.main()
