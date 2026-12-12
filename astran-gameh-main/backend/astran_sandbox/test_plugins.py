"""Plugin-uri: validare, limite, izolare pe proprietar, versiuni. Rulare: cd backend && python3 -m unittest astran_sandbox.test_plugins"""
import asyncio, importlib.util, pathlib, sys, types, unittest
from datetime import datetime, timedelta, timezone

_dir = pathlib.Path(__file__).parent
pkg = types.ModuleType("astran_sandbox"); pkg.__path__ = [str(_dir)]; sys.modules.setdefault("astran_sandbox", pkg)
spec = importlib.util.spec_from_file_location("astran_sandbox.plugins", str(_dir / "plugins.py"))
P = importlib.util.module_from_spec(spec); sys.modules[spec.name] = P; spec.loader.exec_module(P)
run = asyncio.run
T0 = datetime(2026, 1, 1, tzinfo=timezone.utc)


class Cursor:
    def __init__(self, docs, proj): self.docs, self.proj = docs, proj
    def sort(self, k, d): self.docs = sorted(self.docs, key=lambda x: x[k], reverse=d < 0); return self
    async def to_list(self, n):
        drop = {k for k, v in (self.proj or {}).items() if v == 0}
        return [{k: v for k, v in d.items() if k not in drop} for d in self.docs[:n]]


class Coll:
    def __init__(self): self.docs = []
    def _m(self, f): return [d for d in self.docs if all(d.get(k) == v for k, v in f.items())]
    async def insert_one(self, d): self.docs.append(dict(d))
    async def count_documents(self, f): return len(self._m(f))
    def find(self, f, p=None): return Cursor(self._m(f), p)
    async def find_one(self, f, p=None):
        m = self._m(f); drop = {k for k, v in (p or {}).items() if v == 0}
        return {k: v for k, v in m[0].items() if k not in drop} if m else None
    async def update_one(self, f, u):
        for d in self._m(f): d.update(u["$set"])
    async def delete_one(self, f):
        m = self._m(f)
        if m: self.docs.remove(m[0])
        return types.SimpleNamespace(deleted_count=1 if m else 0)


class Db:
    def __init__(self): self.user_plugins = Coll()


OK = {"name": "Row of cubes", "description": "Makes 5 cubes", "permissions": ["scene.create"], "source": "print('hi')"}


class ValidateTests(unittest.TestCase):
    def test_valid_plugin_is_cleaned(self):
        c = P.validate_plugin({**OK, "name": "  Row\x00 of cubes  ", "permissions": ["scene.create", "scene.create", "scene.modify"], "evil": "x", "owner_id": "victim"})
        self.assertEqual(c["name"], "Row of cubes")
        self.assertEqual(c["permissions"], ["scene.create", "scene.modify"])
        self.assertEqual(set(c), {"name", "description", "permissions", "source"})        # nu trec campuri straine (owner_id, status...)

    def test_rejections(self):
        for bad, msg in (("x", "object"), ({**OK, "name": "  "}, "name"), ({**OK, "name": 5}, "name"), ({**OK, "permissions": "all"}, "list"),
                         ({**OK, "permissions": ["scene.create", "network.http"]}, "Unknown permission"), ({**OK, "permissions": ["db.write"]}, "Unknown permission"),
                         ({**OK, "source": "   "}, "source"), ({**OK, "source": None}, "source"),
                         ({**OK, "source": "x" * (P.MAX_SOURCE_CHARS + 1)}, "too long")):
            with self.assertRaisesRegex(ValueError, msg, msg=repr(bad)[:40]):
                P.validate_plugin(bad)

    def test_limits_and_defaults(self):
        c = P.validate_plugin({"name": "n" * 200, "description": "d" * 999, "source": "x=1\n\ty=2\x07"})
        self.assertEqual((len(c["name"]), len(c["description"]), c["permissions"]), (P.MAX_NAME, P.MAX_DESC, []))
        self.assertEqual(c["source"], "x=1\n\ty=2")                                        # \n si \t pastrate, controlul scos


class StoreTests(unittest.TestCase):
    def test_create_list_get_update_delete_with_versions(self):
        db = Db()
        d = run(P.create_plugin(db, "u1", P.validate_plugin(OK), now=T0))
        self.assertTrue(P.valid_plugin_id(d["plugin_id"]))
        self.assertEqual((d["version"], d["status"]), (1, "private"))
        lst = run(P.list_plugins(db, "u1"))
        self.assertEqual(len(lst), 1); self.assertNotIn("source", lst[0])                  # lista nu cara sursa
        self.assertEqual(run(P.get_plugin(db, "u1", d["plugin_id"]))["source"], "print('hi')")
        up = run(P.update_plugin(db, "u1", d["plugin_id"], P.validate_plugin({**OK, "source": "print('v2')"}), now=T0 + timedelta(hours=1)))
        self.assertEqual((up["version"], up["source"]), (2, "print('v2')"))
        self.assertEqual(run(P.get_plugin(db, "u1", d["plugin_id"]))["version"], 2)
        self.assertTrue(run(P.delete_plugin(db, "u1", d["plugin_id"])))
        self.assertEqual(run(P.list_plugins(db, "u1")), [])

    def test_owner_isolation(self):
        db = Db()
        d = run(P.create_plugin(db, "u1", P.validate_plugin(OK), now=T0))
        self.assertIsNone(run(P.get_plugin(db, "u2", d["plugin_id"])))                     # alt utilizator nu-l vede
        self.assertIsNone(run(P.update_plugin(db, "u2", d["plugin_id"], P.validate_plugin(OK))))
        self.assertFalse(run(P.delete_plugin(db, "u2", d["plugin_id"])))
        self.assertEqual(run(P.list_plugins(db, "u2")), [])
        self.assertEqual(len(run(P.list_plugins(db, "u1"))), 1)
        for bad in ("plg_zzz", "../x", "", None, {"$ne": 1}):
            self.assertIsNone(run(P.get_plugin(db, "u1", bad)))
            self.assertFalse(run(P.delete_plugin(db, "u1", bad)))

    def test_per_user_limit(self):
        db = Db()
        for i in range(P.MAX_PLUGINS_PER_USER):
            run(P.create_plugin(db, "u1", P.validate_plugin({**OK, "name": f"p{i}"}), now=T0))
        with self.assertRaisesRegex(ValueError, "limit"):
            run(P.create_plugin(db, "u1", P.validate_plugin(OK)))
        run(P.create_plugin(db, "u2", P.validate_plugin(OK)))                              # alt utilizator are propria limita


if __name__ == "__main__":
    unittest.main()
