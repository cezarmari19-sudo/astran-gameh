"""Raportare profil / grup / obiect Shop peste moderarea existenta (FakeDB, fara retea).

    cd backend && python3 -m unittest astran_sandbox.test_report_system -v
"""
import asyncio
import base64
import unittest
from datetime import timedelta

from astran_sandbox import moderation_service as MS
from astran_sandbox import report_intake as RI
from astran_sandbox.test_support_fakedb import FakeDB

PNG = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 40).decode()
ADMIN = {"user_id": "admin", "is_platform_admin": True}
MOD = {"user_id": "mod", "is_moderator": True}
ME = {"user_id": "u1"}
run = asyncio.run


class ReportSystem(unittest.TestCase):
    def setUp(self):
        self.db = db = FakeDB()

        async def seed():
            await MS.ensure_indexes(db)
            await RI.ensure_indexes(db)
            for uid in ("u1", "u2", "u3", "mod", "admin"):
                await db.users.insert_one({"user_id": uid, "username": uid, "email": uid + "@x.ro", "password_hash": "secret",
                                           "is_moderator": uid == "mod", "is_platform_admin": uid == "admin"})
            await db.groups.insert_one({"group_id": "g1", "name": "Grup", "owner_id": "u2", "token": "PRIVATE"})
            await db.shop_items.insert_one({"item_id": "shop_1", "kind": "script", "owner_id": "u2", "name": "Script",
                                            "is_public": True, "price": 5, "files": [{"name": "main", "source": "x=1"}]})
            await db.clothes_items.insert_one({"item_id": "cloth_1", "owner_id": "u2", "name": "Tricou", "slot": "shirt",
                                               "is_public": True, "price": 0, "render_kind": "texture", "texture_url": "data:x"})
        run(seed())

    def send(self, who=ME, **kw):
        return run(RI.submit_report(self.db, who, **kw))

    def fails(self, code, fn):
        with self.assertRaises(MS.ModerationError) as c:
            fn()
        self.assertEqual(c.exception.code, code)

    def one(self, coll, **flt):
        return run(self.db[coll].find_one(flt, {"_id": 0}))

    def test_user_report_saved(self):
        rid = self.send(target_type="user", target_id="u2", reason="harassment_bullying", details="ma insulta", attachments=[PNG])["report_id"]
        r = self.one("reports", report_id=rid)
        self.assertEqual((r["reporter_id"], r["reported_user_id"], r["status"], r["category"], r["reason_code"]),
                         ("u1", "u2", "pending", "harassment", "harassment_bullying"))
        self.assertIsNotNone(r["created_at"])
        ev = self.one("report_evidence", report_id=rid)["content"]
        self.assertNotIn("password_hash", ev)
        self.assertNotIn("email", ev)
        self.assertEqual(len(run(MS.report_detail(self.db, rid))["attachments"]), 1)

    def test_group_report_keeps_owner_not_token(self):
        rid = self.send(target_type="group", target_id="g1", reason="deceptive_group")["report_id"]
        r = self.one("reports", report_id=rid)
        self.assertEqual((r["reported_user_id"], r["target_ref"]["owner_id"], r["target_ref"]["id"]), ("u2", "u2", "g1"))
        self.assertNotIn("PRIVATE", str(self.one("report_evidence", report_id=rid)))

    def test_shop_and_clothes_items(self):
        for iid, kind in (("shop_1", "script"), ("cloth_1", "clothing")):
            self.assertTrue(run(RI.target_exists(self.db, "shop_item", iid, ME)))
            rid = self.send(target_type="shop_item", target_id=iid, reason="copyright")["report_id"]
            r = self.one("reports", report_id=rid)
            self.assertEqual((r["reported_user_id"], r["target_ref"]["item_kind"], r["category"]), ("u2", kind, "ip_infringement"))
            self.assertIn("content_sha256", self.one("report_evidence", report_id=rid)["content"])

    def test_targets_are_verified_on_server(self):
        self.assertFalse(run(RI.target_exists(self.db, "user", "u1", ME)))
        self.assertFalse(run(RI.target_exists(self.db, "user", "nope", ME)))
        self.assertFalse(run(RI.target_exists(self.db, "group", "g1", {"user_id": "u2"})))
        run(self.db.shop_items.update_one({"item_id": "shop_1"}, {"$set": {"is_public": False}}))
        self.assertFalse(run(RI.target_exists(self.db, "shop_item", "shop_1", ME)))
        run(self.db.shop_purchases.insert_one({"user_id": "u1", "item_id": "shop_1"}))
        self.assertTrue(run(RI.target_exists(self.db, "shop_item", "shop_1", ME)))

    def test_invalid_input(self):
        self.fails("reason_invalid", lambda: self.send(target_type="group", target_id="g1", reason="x"))
        self.fails("details_required", lambda: self.send(target_type="group", target_id="g1", reason="other"))
        for bad in (["data:image/png;base64,QUJD"], ["data:text/html;base64,QUJD"], ["http://x/y.png"], [PNG] * 4):
            with self.assertRaises(MS.ModerationError):
                self.send(target_type="group", target_id="g1", reason="spam", attachments=bad)
        self.assertEqual(run(self.db.reports.count_documents({})), 0)

    def test_duplicates(self):
        kw = dict(target_type="group", target_id="g1", reason="spam")
        rid = self.send(**kw)["report_id"]
        self.fails("duplicate_report", lambda: self.send(**kw))
        self.send(who={"user_id": "u3"}, **kw)                       # alt raportor: permis
        run(MS.decide(self.db, MOD, rid, {"action": "no_action", "reasoning": "nu se confirma nimic"}))
        self.fails("duplicate_report", lambda: self.send(**kw))      # cooldown dupa inchidere
        run(self.db.reports.update_one({"report_id": rid}, {"$set": {"decided_at": MS.now_utc() - timedelta(days=2)}}))
        self.send(**kw)

    def test_rate_limit(self):
        for i in range(RI.HOURLY_LIMIT):
            run(self.db.users.insert_one({"user_id": f"t{i}", "username": f"t{i}", "email": f"t{i}@x.ro"}))
            self.send(target_type="user", target_id=f"t{i}", reason="spam_scam")
        self.fails("rate_limited", lambda: self.send(target_type="user", target_id="u2", reason="spam_scam"))

    def test_moderation_queue_filters_status_history(self):
        a = self.send(target_type="user", target_id="u2", reason="impersonation")["report_id"]
        self.send(target_type="shop_item", target_id="shop_1", reason="fraud")
        ls = lambda **f: run(MS.list_reports(self.db, **f))["total"]
        self.assertEqual((ls(), ls(target_type="shop_item"), ls(reason_code="impersonation"), ls(q="shop_1"), ls(q="u2"),
                          ls(status="pending")), (2, 1, 1, 1, 2, 2))
        run(MS.set_status(self.db, MOD, a, "under_review"))
        self.assertEqual(ls(status="under_review"), 1)
        run(MS.decide(self.db, MOD, a, {"action": "close_resolved", "reasoning": "verificat si rezolvat"}))
        d = run(MS.report_detail(self.db, a))
        self.assertEqual(d["report"]["status"], "resolved")
        self.assertIn("status_changed", [e["event_type"] for e in d["history"]])
        self.assertIn("decision_made", [e["event_type"] for e in d["history"]])
        self.assertTrue(run(MS.verify_audit_chain(self.db))["ok"])

    def test_unauthorized(self):
        rid = self.send(target_type="user", target_id="u2", reason="spam_scam")["report_id"]
        self.fails("forbidden", lambda: run(MS.decide(self.db, ME, rid, {"action": "no_action", "reasoning": "x" * 20})))
        self.fails("not_found", lambda: run(MS.my_report(self.db, "u2", rid)))
        self.fails("admin_required", lambda: run(MS.decide(self.db, MOD, rid, {"action": "suspend_account_permanent",
                                                                              "reasoning": "x" * 20, "tos_provision": "s.1"})))
        run(self.db.reports.update_one({"report_id": rid}, {"$set": {"reported_user_id": "mod"}}))
        self.fails("target_protected", lambda: run(MS.decide(self.db, MOD, rid, {"action": "no_action", "reasoning": "x" * 20})))

    def test_content_action_and_appeal_reversal(self):
        for tt, tid, coll, key in (("group", "g1", "groups", "group_id"), ("shop_item", "cloth_1", "clothes_items", "item_id")):
            rid = self.send(target_type=tt, target_id=tid, reason="spam")["report_id"]
            out = run(MS.decide(self.db, MOD, rid, {"action": "remove_content_policy", "reasoning": "incalca regulile",
                                                    "tos_provision": "s.4"}))
            self.assertEqual(self.one(coll, **{key: tid})["moderation_state"], "removed")
            self.assertNotIn("u1", str(out["statement_of_reasons"]))        # raportorul nu e expus
            self.assertFalse(run(RI.target_exists(self.db, tt, tid, ME)))
            ap = run(MS.submit_appeal(self.db, {"user_id": "u2"}, out["decision"]["decision_id"], grounds="decizia este gresita, va rog revizuiti"))
            run(MS.resolve_appeal(self.db, ADMIN, ap["appeal_id"], outcome="reverse", reasoning="plangerea este intemeiata"))
            self.assertNotIn("moderation_state", self.one(coll, **{key: tid}))
        self.assertTrue(self.one("clothes_items", item_id="cloth_1")["is_public"])


if __name__ == "__main__":
    unittest.main()
