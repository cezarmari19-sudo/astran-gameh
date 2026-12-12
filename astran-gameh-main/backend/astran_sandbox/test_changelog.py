"""Evidenta modificarilor: diferente scena/fisiere, rezumate fara continut, taiere la MAX_CHANGES, jurnalul nu strica salvarea.
Rulare: cd backend && python3 -m unittest astran_sandbox.test_changelog"""
import asyncio, importlib.util, pathlib, sys, types, unittest
from datetime import datetime, timedelta, timezone

_dir = pathlib.Path(__file__).parent
pkg = types.ModuleType("astran_sandbox"); pkg.__path__ = [str(_dir)]; sys.modules.setdefault("astran_sandbox", pkg)
spec = importlib.util.spec_from_file_location("astran_sandbox.changelog", str(_dir / "changelog.py"))
CL = importlib.util.module_from_spec(spec); sys.modules[spec.name] = CL; spec.loader.exec_module(CL)
run = asyncio.run
T0 = datetime(2026, 1, 1, tzinfo=timezone.utc)


class Cursor:
    def __init__(self, docs, proj): self.docs, self.proj = docs, proj
    def sort(self, k, d): self.docs = sorted(self.docs, key=lambda x: x[k], reverse=d < 0); return self
    def skip(self, n): self.docs = self.docs[n:]; return self
    async def to_list(self, n):
        keep = {k for k, v in (self.proj or {}).items() if v == 1}
        return [({k: v for k, v in d.items() if k in keep} if keep else {k: v for k, v in d.items() if k != "_id"}) for d in self.docs[:n]]


class Coll:
    def __init__(self): self.docs = []
    async def insert_one(self, d): self.docs.append(dict(d))
    def find(self, f, p=None): return Cursor([d for d in self.docs if all(d.get(k) == v for k, v in f.items() if not isinstance(v, dict))], p)
    async def delete_many(self, f):
        ids = f["change_id"]["$in"]; self.docs = [d for d in self.docs if not (d["game_id"] == f["game_id"] and d["change_id"] in ids)]


class Db:
    def __init__(self): self.game_changes = Coll()


O = lambda i, **k: {"id": f"o{i}", "type": "cube", "x": 0, **k}


class DiffTests(unittest.TestCase):
    def test_scene_diff_counts(self):
        old = {"objects": [O(1), O(2), O(3)], "sky": "#000", "ground": "#111"}
        new = {"objects": [O(1), O(2, x=5), O(4), O(5)], "sky": "#000", "ground": "#111", "terrain": {"res": 4}}
        d = CL.scene_diff(old, new)
        self.assertEqual((d["added"], d["removed"], d["modified"], d["changed"]), (2, 1, 1, ["terrain"]))
        self.assertEqual(CL.describe_scene(d), "Scene: +2 objects, -1 objects, 1 objects modified, terrain changed")

    def test_no_change_means_no_entry(self):
        s = {"objects": [O(1)], "sky": "#000", "ground": "#111", "ui": [{"id": "a"}]}
        self.assertIsNone(CL.describe_scene(CL.scene_diff(s, {**s, "objects": [dict(O(1))]})))     # aceeasi scena, alta ordine de chei
        self.assertIsNone(CL.describe_scene(CL.scene_diff(None, {})))
        self.assertIsNone(CL.describe_files(CL.files_diff([{"path": "a", "source": "x"}], [{"path": "a", "source": "x"}])))

    def test_ground_sky_and_ui_flags(self):
        d = CL.scene_diff({"objects": [], "sky": "#000"}, {"objects": [], "sky": "#fff", "ui": [{"id": "b"}]})
        self.assertEqual(sorted(d["changed"]), ["ground/sky", "ui"])

    def test_files_diff_counts_only_and_never_names(self):
        d = CL.files_diff([{"path": "secret/boss.lua", "source": "1", "target": "server"}, {"path": "b.lua", "source": "2"}, {"path": "c.lua", "source": "3"}],
                          [{"path": "b.lua", "source": "2x"}, {"path": "c.lua", "source": "3"}, {"path": "new.lua", "source": "4"}])
        self.assertEqual(d, {"added": 1, "deleted": 1, "modified": 1})
        self.assertEqual(CL.describe_files(d), "Files: 1 added, 1 modified, 1 deleted")
        self.assertNotIn("secret", CL.describe_files(d))
        self.assertEqual(CL.files_diff(None, None), {"added": 0, "deleted": 0, "modified": 0})
        self.assertEqual(CL.files_diff([{"path": "a", "source": "1", "target": "server"}], [{"path": "a", "source": "1", "target": "client"}])["modified"], 1)


class RecordTests(unittest.TestCase):
    def test_record_list_newest_first_and_capped(self):
        db = Db()
        for i in range(CL.MAX_CHANGES + 7):
            run(CL.record_change(db, "g1", "u1", "scene", f"s{i}", now=T0 + timedelta(minutes=i)))
        run(CL.record_change(db, "g2", "u2", "files", "other", now=T0))
        rows = run(CL.list_changes(db, "g1", 500))
        self.assertEqual(len(rows), 100)                                         # plafon de citire
        self.assertEqual(rows[0]["summary"], f"s{CL.MAX_CHANGES + 6}")
        self.assertEqual(len([d for d in db.game_changes.docs if d["game_id"] == "g1"]), CL.MAX_CHANGES)
        self.assertEqual(len(run(CL.list_changes(db, "g2"))), 1)                 # alt joc nu e afectat

    def test_invalid_kind_or_empty_summary_ignored_and_failures_swallowed(self):
        db = Db()
        run(CL.record_change(db, "g", "u", "hack", "x")); run(CL.record_change(db, "g", "u", "scene", ""))
        self.assertEqual(db.game_changes.docs, [])
        class Broken:
            @property
            def game_changes(self): raise RuntimeError("db down")
        run(CL.record_change(Broken(), "g", "u", "scene", "x"))                  # nu ridica exceptie
        e = Db(); run(CL.record_change(e, "g", "u", "scene", "x" * 999))
        self.assertEqual(len(e.game_changes.docs[0]["summary"]), 200)


if __name__ == "__main__":
    unittest.main()
