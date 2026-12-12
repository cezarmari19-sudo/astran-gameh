"""Piata de plugin-uri (faza 2): pre-moderare, snapshot imuabil, instalare ca si copie, raportare, retragere.
Rulare: cd backend && python3 -m unittest astran_sandbox.test_plugin_market"""
import asyncio, importlib.util, pathlib, sys, types, unittest
from datetime import datetime, timedelta, timezone

_dir = pathlib.Path(__file__).parent
pkg = types.ModuleType("astran_sandbox"); pkg.__path__ = [str(_dir)]; sys.modules.setdefault("astran_sandbox", pkg)
def _load(name):
    spec = importlib.util.spec_from_file_location(f"astran_sandbox.{name}", str(_dir / f"{name}.py"))
    m = importlib.util.module_from_spec(spec); sys.modules[spec.name] = m; spec.loader.exec_module(m); return m
P = _load("plugins"); M = _load("plugin_market"); pkg.plugins = P
run = asyncio.run
T0 = datetime(2026, 1, 1, tzinfo=timezone.utc)


def _match(d, f):
    for k, v in f.items():
        if isinstance(v, dict):
            if "$in" in v and d.get(k) not in v["$in"]: return False
            if "$ne" in v and d.get(k) == v["$ne"]: return False
        elif d.get(k) != v: return False
    return True


class Cursor:
    def __init__(self, docs, proj): self.docs, self.proj = docs, proj
    def sort(self, k, d): self.docs = sorted(self.docs, key=lambda x: x[k], reverse=d < 0); return self
    async def to_list(self, n):
        drop = {k for k, v in (self.proj or {}).items() if v == 0}; keep = {k for k, v in (self.proj or {}).items() if v == 1}
        return [({k: v for k, v in d.items() if k in keep} if keep else {k: v for k, v in d.items() if k not in drop}) for d in self.docs[:n]]


class Coll:
    def __init__(self): self.docs = []
    def _m(self, f): return [d for d in self.docs if _match(d, f)]
    async def insert_one(self, d): self.docs.append(dict(d))
    async def count_documents(self, f): return len(self._m(f))
    def find(self, f, p=None): return Cursor(self._m(f), p)
    async def find_one(self, f, p=None):
        m = self._m(f); drop = {k for k, v in (p or {}).items() if v == 0}
        return {k: v for k, v in m[0].items() if k not in drop} if m else None
    async def update_one(self, f, u):
        for d in self._m(f)[:1]: d.update(u["$set"])
    async def update_many(self, f, u):
        for d in self._m(f): d.update(u["$set"])


class Db:
    def __init__(self): self.user_plugins, self.plugin_listings = Coll(), Coll()


OK = {"name": "Row of cubes", "description": "Makes cubes", "permissions": ["scene.create"], "source": "print('v1')"}
def mk(db, owner="author", **kw): return run(P.create_plugin(db, owner, P.validate_plugin({**OK, **kw}), now=T0))
def approved(db, plugin, admin="adm", t=0):
    l = run(M.submit_listing(db, plugin, "Alice", now=T0 + timedelta(minutes=t)))
    run(M.approve_listing(db, l["listing_id"], admin, "", now=T0)); return l["listing_id"]


class SubmitTests(unittest.TestCase):
    def test_submit_is_pending_snapshot_and_invisible_in_market(self):
        db = Db(); p = mk(db)
        l = run(M.submit_listing(db, p, "  Alice  ", now=T0))
        self.assertEqual((l["status"], l["author"], l["version"], l["installs"]), ("pending", "Alice", 1, 0))
        self.assertEqual(run(M.list_market(db)), [])                                    # pre-moderare: nimic public inainte de aprobare
        self.assertEqual(len(run(M.admin_queue(db, "pending"))), 1)

    def test_one_pending_and_same_approved_version_refused_installed_cannot_be_republished(self):
        db = Db(); p = mk(db)
        run(M.submit_listing(db, p, "A", now=T0))
        with self.assertRaisesRegex(ValueError, "already waiting"): run(M.submit_listing(db, p, "A"))
        lid = run(M.admin_queue(db, "pending"))[0]["listing_id"]; run(M.approve_listing(db, lid, "adm", ""))
        with self.assertRaisesRegex(ValueError, "already published"): run(M.submit_listing(db, p, "A"))
        inst = run(M.install_listing(db, "buyer", lid, now=T0))
        with self.assertRaisesRegex(ValueError, "installed"): run(M.submit_listing(db, {**inst, "owner_id": "buyer"}, "B"))


class ApproveTests(unittest.TestCase):
    def test_only_pending_can_be_approved_and_moderated_states_are_not_reinstated_by_staff(self):
        db = Db(); l = run(M.submit_listing(db, mk(db), "A", now=T0))["listing_id"]
        with self.assertRaises(LookupError): run(M.approve_listing(db, "lst_000000000000", "adm"))
        r = run(M.approve_listing(db, l, "adm", " looks fine ", now=T0))
        self.assertEqual((r["status"], r["review"]["by"], r["review"]["note"]), ("approved", "adm", "looks fine"))
        with self.assertRaisesRegex(ValueError, "approved"): run(M.approve_listing(db, l, "adm"))                   # nu se aproba de doua ori
        # starile puse de DSA (suspended / removed / rejected) NU se pot "aproba" de personal: doar plangerea sau o decizie noua le schimba
        for st in ("suspended", "removed", "rejected", "withdrawn"):
            db.plugin_listings.docs[0]["status"] = st
            with self.assertRaisesRegex(ValueError, st): run(M.approve_listing(db, l, "adm"))

    def test_new_version_supersedes_the_old_approved_one(self):
        db = Db(); p = mk(db)
        v1 = approved(db, p)
        p2 = {**p, "version": 2, "source": "print('v2')"}
        v2 = approved(db, p2, t=5)
        self.assertEqual([m["listing_id"] for m in run(M.list_market(db))], [v2])
        self.assertEqual(run(M.get_listing(db, v1))["status"], "superseded")

    def test_approved_listing_is_immutable_snapshot_even_if_author_edits_plugin(self):
        db = Db(); p = mk(db); lid = approved(db, p)
        run(P.update_plugin(db, "author", p["plugin_id"], P.validate_plugin({**OK, "source": "print('EVIL v2')", "permissions": ["scene.delete"]})))
        inst = run(M.install_listing(db, "buyer", lid))
        self.assertEqual((inst["source"], inst["permissions"]), ("print('v1')", ["scene.create"]))   # ce a aprobat personalul, nu ce a editat autorul


class AgeGateTests(unittest.TestCase):
    def test_only_16_plus_and_18_plus_can_publish(self):
        self.assertEqual(M.publish_age_check("16_17")[0], True)
        self.assertEqual(M.publish_age_check("18_plus")[0], True)
        for band in ("under_16", None, "", "13_15", "adult", 18):
            ok, why = M.publish_age_check(band)
            self.assertFalse(ok, band); self.assertIn("16", why)
        self.assertFalse(M.publish_age_check("18_plus", limited=True)[0])           # cont cu functii limitate pana la verificare
        self.assertFalse(M.publish_age_check("16_17", restricted=True)[0])
        self.assertEqual(M.PUBLISH_BANDS, ("16_17", "18_plus"))

    def test_gate_fed_by_the_real_age_policy_is_fail_closed_and_ignores_forged_fields(self):
        from astran_sandbox import age_policy as AP
        for forged in (None, {}, {"age_band": "18_plus", "age_category": "adult_18"}, {"age_band": "16_17", "is_adult": True}):
            info = AP.evaluate_access(forged)               # varsta se DERIVA pe server (DOB criptat + atestare), nu din campuri trimise
            ok, why = M.publish_age_check(info.band, info.limited, info.restricted)
            self.assertFalse(ok, forged)
            self.assertTrue(why)


class InstallTests(unittest.TestCase):
    def test_install_copies_with_origin_counts_and_requires_approval(self):
        db = Db(); p = mk(db); l = run(M.submit_listing(db, p, "Alice", now=T0))["listing_id"]
        with self.assertRaises(LookupError): run(M.install_listing(db, "buyer", l))     # pending: nu se poate instala
        run(M.approve_listing(db, l, "adm", ""))
        inst = run(M.install_listing(db, "buyer", l))
        self.assertEqual((inst["owner_id"], inst["status"], inst["origin"]["author"], inst["origin"]["version"]), ("buyer", "private", "Alice", 1))
        self.assertNotEqual(inst["plugin_id"], p["plugin_id"])
        self.assertEqual(inst["origin_listing_id"], l)                                    # camp plat: moderarea dezactiveaza copiile dupa el
        self.assertEqual(run(M.get_listing(db, l))["installs"], 1)
        self.assertEqual(run(P.list_plugins(db, "buyer"))[0]["origin"]["listing_id"], l)
        run(M.withdraw_plugin(db, "author", p["plugin_id"]))
        self.assertEqual(len(run(P.list_plugins(db, "buyer"))), 1)                      # retragerea nu sterge copiile instalate
        with self.assertRaises(LookupError): run(M.install_listing(db, "buyer2", l))

    def test_install_respects_the_per_user_limit_and_rejects_forged_ids(self):
        db = Db(); l = approved(db, mk(db))
        for i in range(P.MAX_PLUGINS_PER_USER): mk(db, owner="full", name=f"p{i}")
        with self.assertRaisesRegex(ValueError, "limit"): run(M.install_listing(db, "full", l))
        for bad in ("lst_zz", "../x", "", None, {"$ne": 1}):
            with self.assertRaises(LookupError): run(M.install_listing(db, "u", bad))


class WithdrawAndSearchTests(unittest.TestCase):
    def test_withdraw_rules_status_map_and_search(self):
        db = Db(); p = mk(db); l = approved(db, p)
        run(M.submit_listing(db, mk(db, name="Bridge builder", description="builds bridges"), "Zed", now=T0 + timedelta(days=1)))
        self.assertEqual(run(M.status_by_plugin(db, "author"))[p["plugin_id"]]["status"], "approved")
        self.assertEqual(run(M.withdraw_plugin(db, "author", p["plugin_id"])), 1)
        self.assertEqual(run(M.withdraw_plugin(db, "other-user", p["plugin_id"])), 0)
        self.assertEqual(run(M.status_by_plugin(db, "author"))[p["plugin_id"]]["status"], "withdrawn")
        self.assertEqual(run(M.list_market(db)), [])
        approved(db, mk(db, owner="o2", name="Bridge builder", description="builds bridges"))
        approved(db, mk(db, owner="o3", name="Cube row", description="rows"))
        self.assertEqual([m["name"] for m in run(M.list_market(db, "BRIDGE"))], ["Bridge builder"])
        self.assertNotIn("source", run(M.list_market(db))[0])                           # lista de piata nu cara codul
        self.assertIn("source", run(M.admin_queue(db, "approved"))[0])                  # personalul il vede

    def test_a_plugin_under_moderation_cannot_be_withdrawn_to_dodge_the_complaint(self):
        db = Db(); p = mk(db); l = approved(db, p)
        db.plugin_listings.docs[0].update(status="suspended", moderation_state="restricted", moderation_decision_id="dec_x")
        self.assertEqual(run(M.withdraw_plugin(db, "author", p["plugin_id"])), 0)
        self.assertEqual(run(M.get_listing(db, l))["status"], "suspended")
        self.assertEqual(run(M.status_by_plugin(db, "author"))[p["plugin_id"]]["moderation_state"], "restricted")


if __name__ == "__main__":
    unittest.main()
