"""Plugin-uri in fluxul DSA EXISTENT (tinta "plugin" in moderation_service): raportare / notificare Art.16, dovezi cu codul integral,
decizie cu motivare (Art.17) catre autor, dezactivarea copiilor instalate, plangere interna (Art.20) cu reversibilitate, caz din
proprie initiativa (respingerea unui plugin in review), mapare in baza de date de transparenta.
Foloseste aceleasi fixture-uri ca test_moderation. Rulare: cd backend && python3 -m unittest astran_sandbox.test_plugin_dsa"""
import json
import unittest

from astran_sandbox import moderation_service as MS
from astran_sandbox import plugins as PL
from astran_sandbox import dsa_tdb as TDB
from astran_sandbox.test_moderation import Base, run, raises, LONG

LID = "lst_a1b2c3d4e5f6"
SRC = "-- plugin\n" + "local x = 1\n" * 400          # > 2000 caractere: dovada trebuie sa pastreze codul INTEGRAL


class PluginDsaBase(Base):
    def setUp(self):
        super().setUp()
        self.publish()

    def publish(self, lid=LID, status="approved", owner="bad"):
        run(self.db.plugin_listings.insert_one({
            "listing_id": lid, "plugin_id": "plg_000000000001", "owner_id": owner, "author": "offender", "name": "Evil Plugin",
            "description": "does things", "permissions": ["scene.delete"], "source": SRC, "version": 1, "status": status,
            "installs": 2, "submitted_at": MS.now_utc(), "review": None}))

    def install(self, user="other", lid=LID, pid="plg_c0000000000a"):
        run(self.db.user_plugins.insert_one({
            "plugin_id": pid, "owner_id": user, "name": "Evil Plugin", "description": "", "permissions": ["scene.delete"], "source": SRC,
            "version": 1, "status": "private", "origin_listing_id": lid, "origin": {"listing_id": lid, "author": "offender"}}))

    def listing(self, lid=LID):
        return run(self.db.plugin_listings.find_one({"listing_id": lid}))

    def copy(self, pid="plg_c0000000000a"):
        return run(self.db.user_plugins.find_one({"plugin_id": pid}))


class ReportAndEvidence(PluginDsaBase):
    def test_report_stores_full_code_as_evidence_and_resolves_the_author(self):
        rid, rc = self.report(target_type="plugin", target_id=LID, category="malware" if "malware" in MS.CATEGORIES else "other")
        r = run(self.db.reports.find_one({"report_id": rid}))
        self.assertEqual((r["target_type"], r["target_id"], r["reported_user_id"]), ("plugin", LID, "bad"))      # autorul, nu mesajul/jocul
        self.assertEqual(r["status"], MS.STATUS_PENDING)
        ev = run(self.db.report_evidence.find_one({"report_id": rid}))
        self.assertEqual(ev["content"]["source"], SRC, "codul se pastreaza integral (nu trunchiat la 2000)")
        self.assertGreater(len(SRC), 2000)
        self.assertEqual((ev["content"]["name"], ev["content"]["permissions"]), ("Evil Plugin", ["scene.delete"]))
        self.assertEqual(len(ev["sha256"]), 64)
        self.assertEqual(rc["reported_content"]["summary"], "Evil Plugin")
        self.assertEqual([n["kind"] for n in run(MS.list_notifications(self.db, "rep"))], ["report_receipt"])

    def test_art16_notice_with_plugin_location_is_a_dsa_notice(self):
        rid, rc = self.report(target_type="plugin", target_id=LID, kind=MS.KIND_NOTICE, category="illegal_content",
                              notice=self.notice_body(content_location=f"astran://plugin/{LID}"))
        self.assertTrue(rc["is_dsa_notice"])
        self.assertEqual(run(self.db.reports.find_one({"report_id": rid}))["target_type"], "plugin")
        ref = MS.parse_content_reference(f"astran://plugin/{LID}")
        self.assertEqual(tuple(ref)[:2] if isinstance(ref, (tuple, list)) else (ref.get("target_type"), ref.get("target_id")), ("plugin", LID))

    def test_existing_target_types_are_unaffected(self):
        rid, _ = self.report()                                               # game, ca inainte
        self.assertEqual(run(self.db.report_evidence.find_one({"report_id": rid}))["content"]["title"], "Bad Game")
        rid2, _ = self.report(target_type="message", target_id="gm1")
        self.assertEqual(run(self.db.reports.find_one({"report_id": rid2}))["reported_user_id"], "bad")


class DecisionEffects(PluginDsaBase):
    def test_removal_takes_the_listing_down_disables_installed_copies_and_hides_their_code(self):
        self.install(); self.install(user="rep", pid="plg_c0000000000b")
        self.publish(lid="lst_ffffffffffff")                                  # alt plugin, neatins
        self.install(user="other", lid="lst_ffffffffffff", pid="plg_c0000000000c")
        rid, _ = self.report(target_type="plugin", target_id=LID)
        out = self.decide(rid, action="remove_content_policy", tos_provision="Plugin rules 2.1")
        l = self.listing()
        self.assertEqual((l["status"], l["moderation_state"]), ("removed", "removed"))
        self.assertEqual(l["moderation_decision_id"], out["decision"]["decision_id"])
        for pid in ("plg_c0000000000a", "plg_c0000000000b"):
            c = self.copy(pid)
            self.assertTrue(c["moderation_disabled"])
            self.assertEqual(PL.full(c)["source"], "", "copia dezactivata nu mai ofera codul")
            self.assertTrue(PL.full(c)["moderation_disabled"])
        other = self.copy("plg_c0000000000c")
        self.assertNotIn("moderation_disabled", other); self.assertEqual(PL.full(other)["source"], SRC)
        self.assertEqual(self.listing("lst_ffffffffffff")["status"], "approved")
        sor = out["statement_of_reasons"]
        self.assertEqual((sor["affected_user_id"], sor["content"]["target_type"], sor["content"]["summary"]), ("bad", "plugin", "Evil Plugin"))
        self.assertTrue(sor["redress"]["internal_complaint"]["available"])
        self.assertNotIn('"rep"', json.dumps(sor, default=str))              # identitatea notificatorului nu apare
        self.assertEqual(run(self.db.reports.find_one({"report_id": rid}))["status"], "resolved")

    def test_restriction_suspends_a_published_plugin(self):
        self.install()
        rid, _ = self.report(target_type="plugin", target_id=LID)
        self.decide(rid, action="restrict_content", tos_provision="Plugin rules 2.1")
        self.assertEqual((self.listing()["status"], self.listing()["moderation_state"]), ("suspended", "restricted"))
        self.assertTrue(self.copy()["moderation_disabled"])
        self.assertEqual([m for m in run(self.db.plugin_listings.find({"status": "approved"}).to_list(10))], [])

    def test_affected_author_can_read_the_statement_and_others_cannot(self):
        rid, _ = self.report(target_type="plugin", target_id=LID)
        d = self.decide(rid, action="remove_content_policy", tos_provision="Plugin rules 2.1")["decision"]
        self.assertEqual(run(MS.my_decision(self.db, "bad", d["decision_id"]))["statement_of_reasons"]["decision_id"], d["decision_id"])
        with raises("not_found"):
            run(MS.my_decision(self.db, "other", d["decision_id"]))
        kinds = [n["kind"] for n in run(MS.list_notifications(self.db, "bad"))]
        self.assertTrue(kinds, "autorul primeste notificare despre decizie")

    def test_a_missing_listing_is_not_found(self):
        rid, _ = self.report(target_type="plugin", target_id="lst_000000000000")
        with raises("content_not_found"):
            self.decide(rid, action="remove_content_policy", tos_provision="xx")


class AppealReversal(PluginDsaBase):
    def appeal(self, did):
        return run(MS.submit_appeal(self.db, self.U["bad"], did, grounds="I disagree: the plugin only does what its description says."))

    def test_successful_complaint_restores_listing_and_reenables_copies(self):
        self.install()
        rid, _ = self.report(target_type="plugin", target_id=LID)
        did = self.decide(rid, action="remove_content_policy", tos_provision="Plugin rules 2.1")["decision"]["decision_id"]
        self.assertEqual(self.listing()["status"], "removed")
        a = self.appeal(did)
        run(MS.start_appeal_review(self.db, self.U["m2"], a["appeal_id"]))
        out = run(MS.resolve_appeal(self.db, self.U["m2"], a["appeal_id"], outcome="reverse", reasoning="The plugin does not breach rule 2.1; reversing."))
        self.assertEqual(out["status"], "decision_reversed")
        l = self.listing()
        self.assertEqual(l["status"], "approved"); self.assertNotIn("moderation_state", l); self.assertNotIn("moderation_decision_id", l)
        c = self.copy()
        self.assertNotIn("moderation_disabled", c); self.assertEqual(PL.full(c)["source"], SRC)
        self.assertEqual(run(self.db.moderation_decisions.find_one({"decision_id": did}))["status"], "reversed")
        ev = [e["event_type"] for e in run(MS.audit_history(self.db, decision_id=did))]
        for must in ("decision_made", "appeal_submitted", "decision_reversed", "appeal_resolved"):
            self.assertIn(must, ev)

    def test_maintained_decision_keeps_everything_disabled(self):
        self.install()
        rid, _ = self.report(target_type="plugin", target_id=LID)
        did = self.decide(rid, action="remove_content_policy", tos_provision="Plugin rules 2.1")["decision"]["decision_id"]
        a = self.appeal(did)
        run(MS.resolve_appeal(self.db, self.U["adm"], a["appeal_id"], outcome="maintain", reasoning="The plugin clearly breaches rule 2.1."))
        self.assertEqual(self.listing()["status"], "removed"); self.assertTrue(self.copy()["moderation_disabled"])

    def test_reversal_does_not_touch_copies_disabled_by_a_different_decision(self):
        self.install()
        rid, _ = self.report(target_type="plugin", target_id=LID)
        d1 = self.decide(rid, action="restrict_content", tos_provision="Plugin rules 2.1")["decision"]["decision_id"]
        rid2, _ = self.report(target_type="plugin", target_id=LID, reporter="other")
        run(self.db.user_plugins.update_many({"origin_listing_id": LID}, {"$set": {"moderation_decision_id": "dec_other"}}))
        a = self.appeal(d1)
        run(MS.resolve_appeal(self.db, self.U["adm"], a["appeal_id"], outcome="reverse", reasoning="Reversing the first decision only; fine."))
        self.assertTrue(self.copy()["moderation_disabled"], "copiile blocate de ALTA decizie raman blocate")


class OwnInitiativeRejection(PluginDsaBase):
    """Respingerea unui plugin aflat in review = decizie DSA (nu o nota de admin): motivare catre autor + drept de plangere."""
    def test_rejecting_a_pending_plugin_is_a_dsa_decision_and_appealable(self):
        self.publish(lid="lst_111111111111", status="pending")
        case = run(MS.open_own_initiative_case(self.db, self.U["m1"], target_type="plugin", target_id="lst_111111111111",
                                               category="other", summary="Pending plugin deletes every object without confirmation."))
        out = run(MS.decide(self.db, self.U["m1"], case["report_id"], {"action": "remove_content_policy", "tos_provision": "Plugin rules 2.1",
                                                                       "reasoning": "It deletes user objects silently, which the rules forbid."}))
        l = self.listing("lst_111111111111")
        self.assertEqual((l["status"], l["moderation_state"]), ("rejected", "removed"), "un plugin in review devine 'rejected', nu 'removed'")
        sor = out["statement_of_reasons"]
        self.assertEqual((sor["affected_user_id"], sor["content"]["target_type"]), ("bad", "plugin"))
        self.assertTrue(sor["redress"]["internal_complaint"]["available"])
        did = out["decision"]["decision_id"]
        a = run(MS.submit_appeal(self.db, self.U["bad"], did, grounds="I disagree: version 2 asks for confirmation before deleting."))
        run(MS.resolve_appeal(self.db, self.U["adm"], a["appeal_id"], outcome="reverse", reasoning="The plugin is acceptable; back to the review queue."))
        self.assertEqual(self.listing("lst_111111111111")["status"], "pending", "plangerea admisa il readuce in coada de review")

    def test_own_initiative_validation_is_unchanged_for_other_types(self):
        for tt in ("user", "game", "message", "plugin"):
            tid = {"user": "bad", "game": "g1", "message": "gm1", "plugin": LID}[tt]
            self.assertEqual(run(MS.open_own_initiative_case(self.db, self.U["m1"], target_type=tt, target_id=tid, category="other",
                                                            summary="A sufficiently long summary of the case."))["status"], MS.STATUS_PENDING)
        with raises("target_invalid"):
            run(MS.open_own_initiative_case(self.db, self.U["m1"], target_type="widget", target_id="x", category="other",
                                            summary="A sufficiently long summary of the case."))


class TransparencyMapping(PluginDsaBase):
    def test_tdb_payload_maps_a_plugin_decision_without_code_or_identity(self):
        rid, _ = self.report(target_type="plugin", target_id=LID)
        out = self.decide(rid, action="remove_content_policy", tos_provision="Plugin rules 2.1")
        report = run(self.db.reports.find_one({"report_id": rid}))
        p, issues = TDB.build_payload(out["statement_of_reasons"], out["decision"], report, forbidden=["offender"])
        self.assertEqual(p["content_type"], ["CONTENT_TYPE_OTHER"])
        self.assertEqual(p["content_type_other"], "Studio plugin (script)")
        self.assertNotIn("local x = 1", json.dumps(p, default=str), "codul nu pleaca spre baza de date publica")
        self.assertNotIn("personal_identifier_in_payload", issues)
        self.assertNotIn("offender", json.dumps(p, default=str))


class TransparencyReport(PluginDsaBase):
    def test_plugin_decisions_are_counted_in_the_dsa_transparency_report_without_identifiers(self):
        from datetime import datetime, timezone
        from astran_sandbox import dsa_transparency as TR
        rid, _ = self.report(target_type="plugin", target_id=LID)
        self.decide(rid, action="remove_content_policy", tos_provision="Plugin rules 2.1")
        rep = run(TR.build_report(self.db, datetime(2020, 1, 1, tzinfo=timezone.utc), datetime(2100, 1, 1, tzinfo=timezone.utc)))
        allm = rep["all_moderation_decisions"]
        self.assertEqual((allm["decisions_total"], allm["statements_of_reasons_issued"]), (1, 1))
        self.assertEqual(allm["by_restriction_type"], {"visibility_restriction": 1})
        TR.assert_no_identifiers(rep)                                   # niciun id de utilizator / continut in raport


class StaticWiring(unittest.TestCase):
    """Rutele nu pot rula fara FastAPI in acest mediu: verificam STATIC (cod sursa) ca legaturile cu fluxul DSA exista (ca in test_age_system)."""
    @classmethod
    def setUpClass(cls):
        from pathlib import Path
        base = Path(__file__).resolve().parent
        cls.routes = (base / "routes.py").read_text(encoding="utf-8")
        cls.server = (base.parent / "server.py").read_text(encoding="utf-8")
        cls.mod_routes = (base / "moderation_routes.py").read_text(encoding="utf-8")
        cls.dsa_routes = (base / "dsa_routes.py").read_text(encoding="utf-8")

    def fn(self, name):
        i = self.routes.index(f"async def {name}")
        j = self.routes.find("    @router.", i + 10)
        return self.routes[i: j if j > 0 else len(self.routes)]

    def test_plugin_is_an_accepted_target_everywhere_a_report_or_notice_enters(self):
        self.assertIn('target_type: Literal["user", "game", "message", "plugin", "group", "shop_item"]', self.server)          # POST /reports
        self.assertIn('class NoticeBody(_Strict):\n    target_type: Literal["user", "game", "message", "plugin", "group", "shop_item"]', self.mod_routes)
        self.assertIn('class OwnInitiativeBody(_Strict):\n    target_type: Literal["user", "game", "message", "plugin", "group", "shop_item"]', self.dsa_routes)

    def test_only_published_plugins_of_others_can_be_reported(self):
        i = self.server.index('if body.target_type == "plugin":')
        seg = self.server[i:i + 900]
        for must in ('"approved", "suspended", "withdrawn", "superseded"', 'pl.get("owner_id") != current["user_id"]'):
            self.assertIn(must, seg)
        for hidden in ('"pending"', '"rejected"', '"removed"'):
            self.assertNotIn(hidden, seg, "un plugin nevizibil altora nu se poate raporta (nu confirmam existenta lui)")

    def test_submit_is_age_gated_by_the_server_policy_and_content_checked(self):
        seg = self.fn("submit_my_plugin")
        for must in ("_AP.evaluate_access(current)", "_market.publish_age_check(info.band, info.limited, info.restricted)",
                     "_content_policy.enforce_publication(", 'target_type="plugin"', "_content_policy.open_review_case("):
            self.assertIn(must, seg)
        self.assertLess(seg.index("publish_age_check"), seg.index("get_plugin"), "poarta de varsta se aplica INAINTE de orice altceva")

    def test_reject_and_suspend_are_dsa_decisions_and_staff_is_checked_on_every_admin_endpoint(self):
        seg = self.fn("market_admin_review")
        for must in ("_require_staff(current)", "_MS.open_own_initiative_case(", "_MS.decide(", "remove_content_policy", "restrict_content", "ModerationError"):
            self.assertIn(must, seg)
        self.assertNotIn("review_listing", self.routes)                  # nu mai exista cale de respingere/suspendare fara decizie DSA
        for name in ("market_admin_queue", "market_admin_review"):
            self.assertIn("_require_staff(current)", self.fn(name), name)
        self.assertIn("_MS.role_of(current)", self.routes[self.routes.index("def _require_staff"):][:300])

    def test_no_parallel_report_system_is_left(self):
        for dead in ("plugin_reports", "report_listing", "admin_reports", "resolve_report", "PluginReportBody"):
            self.assertNotIn(dead, self.routes)

    def test_installed_copy_serves_no_code_when_disabled_by_moderation(self):
        seg = self.fn("get_my_plugin")
        self.assertIn("_plugins.full(doc)", seg)                         # full() goleste sursa pentru moderation_disabled (testat mai sus)


if __name__ == "__main__":
    unittest.main()
