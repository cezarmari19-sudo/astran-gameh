"""Istoric de versiuni: creare, taiere la MAX_VERSIONS, listare fara continut, restaurare/stergere si respingerea id-urilor false.
Rulare: cd backend && python3 -m unittest astran_sandbox.test_versions"""
import asyncio, importlib.util, pathlib, sys, types, unittest
from datetime import datetime, timedelta, timezone

_dir = pathlib.Path(__file__).parent
pkg = types.ModuleType("astran_sandbox"); pkg.__path__ = [str(_dir)]; sys.modules.setdefault("astran_sandbox", pkg)
spec = importlib.util.spec_from_file_location("astran_sandbox.versions", str(_dir / "versions.py"))
V = importlib.util.module_from_spec(spec); sys.modules[spec.name] = V; spec.loader.exec_module(V)


class FakeCursor:
    # ca MongoDB: sortarea/skip se fac pe documentele stocate; proiectia se aplica la citire
    def __init__(self, docs, proj=None): self.docs = docs; self.proj = proj
    def sort(self, key, direction): self.docs = sorted(self.docs, key=lambda d: d[key], reverse=direction < 0); return self
    def skip(self, n): self.docs = self.docs[n:]; return self
    async def to_list(self, n): return [_project(d, self.proj) for d in self.docs[:n]]


def _match(d, flt):
    for k, v in flt.items():
        if isinstance(v, dict) and "$in" in v:
            if d.get(k) not in v["$in"]: return False
        elif d.get(k) != v: return False
    return True


def _project(d, proj):
    d = dict(d); d.pop("_id", None)
    if not proj: return d
    drop = {k for k, v in proj.items() if v == 0}
    keep = {k for k, v in proj.items() if v == 1}
    if keep: return {k: v for k, v in d.items() if k in keep}
    return {k: v for k, v in d.items() if k not in drop}


class FakeColl:
    def __init__(self): self.docs = []
    async def create_index(self, *a, **k): return None
    async def insert_one(self, doc): self.docs.append(dict(doc))
    def find(self, flt, proj=None): return FakeCursor([d for d in self.docs if _match(d, flt)], proj)
    async def find_one(self, flt, proj=None):
        for d in self.docs:
            if _match(d, flt): return _project(d, proj)
        return None
    async def delete_many(self, flt):
        n = len(self.docs); self.docs = [d for d in self.docs if not _match(d, flt)]; return types.SimpleNamespace(deleted_count=n - len(self.docs))
    async def delete_one(self, flt):
        for i, d in enumerate(self.docs):
            if _match(d, flt): del self.docs[i]; return types.SimpleNamespace(deleted_count=1)
        return types.SimpleNamespace(deleted_count=0)


class FakeDb:
    def __init__(self): self.game_versions = FakeColl()


def run(coro): return asyncio.run(coro)
T0 = datetime(2026, 1, 1, tzinfo=timezone.utc)
SCENE = {"objects": [{"id": "a", "type": "cube"}, {"id": "b", "type": "cube"}], "sky": "#000", "ground": "#111", "terrain": {"res": 4}}


class VersionTests(unittest.TestCase):
    def test_create_and_list_without_heavy_content(self):
        db = FakeDb()
        d = run(V.create_version(db, "g1", scene=SCENE, files=[{"path": "main.lua", "source": "print(1)"}], folders=["lib"], rev=7, label="  Before   boss fight  ", kind="manual", user_id="u1", now=T0))
        self.assertTrue(V.valid_version_id(d["version_id"]))
        self.assertEqual((d["label"], d["rev"], d["object_count"], d["file_count"], d["has_terrain"]), ("Before boss fight", 7, 2, 1, True))
        listed = run(V.list_versions(db, "g1"))
        self.assertEqual(len(listed), 1)
        for heavy in ("scene", "files", "folders"):
            self.assertNotIn(heavy, listed[0])
        self.assertEqual(run(V.list_versions(db, "other-game")), [])

    def test_defaults_and_validation(self):
        d = V.build_version_doc("g", scene=None, files=None, folders=None, rev="x", label=None, kind="publish", user_id="u")
        self.assertEqual((d["label"], d["rev"], d["object_count"], d["scene"]), ("Published", 0, 0, {}))
        self.assertEqual(V.clean_label("x" * 500, "d").__len__(), V.MAX_LABEL)
        with self.assertRaises(ValueError):
            V.build_version_doc("g", scene={}, files=[], folders=[], rev=0, label="x", kind="hack", user_id="u")

    def test_history_is_capped_oldest_first(self):
        db = FakeDb()
        ids = [run(V.create_version(db, "g1", scene=SCENE, files=[], folders=[], rev=i, label=f"v{i}", kind="manual", user_id="u", now=T0 + timedelta(minutes=i)))["version_id"] for i in range(V.MAX_VERSIONS + 5)]
        listed = run(V.list_versions(db, "g1"))
        self.assertEqual(len(listed), V.MAX_VERSIONS)
        self.assertEqual(listed[0]["label"], f"v{V.MAX_VERSIONS + 4}")           # cea mai noua prima
        self.assertIsNone(run(V.get_version(db, "g1", ids[0])))                    # cele mai vechi 5 au disparut
        self.assertIsNotNone(run(V.get_version(db, "g1", ids[-1])))
        run(V.create_version(db, "g2", scene=SCENE, files=[], folders=[], rev=0, label="other", kind="manual", user_id="u", now=T0))
        self.assertEqual(len(run(V.list_versions(db, "g1"))), V.MAX_VERSIONS)      # alt joc nu afecteaza taierea

    def test_get_and_delete_are_scoped_to_the_game_and_reject_forged_ids(self):
        db = FakeDb()
        d = run(V.create_version(db, "g1", scene=SCENE, files=[], folders=[], rev=0, label="x", kind="manual", user_id="u", now=T0))
        full = run(V.get_version(db, "g1", d["version_id"]))
        self.assertEqual(len(full["scene"]["objects"]), 2)                         # restaurarea primeste scena completa
        self.assertIsNone(run(V.get_version(db, "g2", d["version_id"])))           # alt joc: nu se vede
        for bad in ("ver_zzz", "../../x", "", None, {"$ne": 1}, "ver_" + "g" * 12):
            self.assertIsNone(run(V.get_version(db, "g1", bad)))
            self.assertFalse(run(V.delete_version(db, "g1", bad)))
        self.assertFalse(run(V.delete_version(db, "g2", d["version_id"])))
        self.assertTrue(run(V.delete_version(db, "g1", d["version_id"])))
        self.assertEqual(run(V.list_versions(db, "g1")), [])


if __name__ == "__main__":
    unittest.main()
