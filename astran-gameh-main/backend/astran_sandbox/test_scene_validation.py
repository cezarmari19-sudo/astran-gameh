"""python -m unittest astran_sandbox.test_scene_validation"""
import unittest
from astran_sandbox.scene_validation import clean_scene, MAX_SCENE_OBJECTS


class SceneValidationTests(unittest.TestCase):
    def test_legit_scene_roundtrips(self):
        s = {"objects": [{"id": "o1", "type": "cube", "x": 1, "y": 2, "z": 3, "color": "#ff0000", "scale": 2,
                          "rx": 10, "visible": False, "solid": True, "name": "Box"},
                         {"id": "sp", "type": "spawn", "spawnKind": "checkpoint", "initial": True, "enabled": True}],
             "sky": "#112233", "ground": "#445566", "groundWidth": 100, "groundDepth": 50}
        c = clean_scene(s)
        self.assertEqual(c["objects"][0]["x"], 1.0)
        self.assertEqual(c["objects"][0]["color"], "#ff0000")
        self.assertEqual(c["objects"][1]["spawnKind"], "checkpoint")
        self.assertEqual((c["groundWidth"], c["groundDepth"]), (100.0, 50.0))

    def test_abusive_structure_rejected(self):
        for bad in ([], "x", None, {"objects": "no"}, {"objects": [{"id": "a", "type": "cube"}] * (MAX_SCENE_OBJECTS + 1)}):
            with self.assertRaises(ValueError):
                clean_scene(bad)

    def test_dirty_values_are_cleaned_not_rejected(self):
        c = clean_scene({"objects": [
            {"id": "a", "type": "cube", "x": float("nan"), "y": 1e30, "color": "javascript:1", "scale": -5, "evil": {"deep": 1}},
            {"id": "bad id!", "type": "cube"}, {"type": "cube"}, "str", None],
            "sky": "red", "groundWidth": 10 ** 9, "extra": 1})
        self.assertEqual(len(c["objects"]), 1)
        o = c["objects"][0]
        self.assertEqual((o["x"], o["y"], o["color"], o["scale"]), (0.0, 1_000_000.0, "#a3a3a3", 0.0))
        self.assertNotIn("evil", o)
        self.assertEqual(c["sky"], "#0F1012")
        self.assertEqual(c["groundWidth"], 2000.0)
        self.assertNotIn("extra", c)

    def test_empty_scene_ok(self):
        self.assertEqual(clean_scene({})["objects"], [])


    def test_shop_model_object_keeps_real_asset_id(self):
        c = clean_scene({"objects": [
            {"id": "m1", "type": "model", "assetId": "itm_abc123", "x": 2, "y": 0, "z": -3, "ry": 90,
             "scale": 1.5, "ex": 2, "ey": 3, "ez": 1, "color": "#ffffff", "evil": 1},
        ]})
        o = c["objects"][0]
        self.assertEqual((o["type"], o["assetId"]), ("model", "itm_abc123"))
        self.assertEqual((o["x"], o["z"], o["ry"], o["scale"]), (2.0, -3.0, 90.0, 1.5))
        self.assertEqual((o["ex"], o["ey"], o["ez"]), (2.0, 3.0, 1.0))
        self.assertNotIn("evil", o)

    def test_shop_model_without_valid_asset_id_is_dropped(self):
        c = clean_scene({"objects": [
            {"id": "m1", "type": "model"},
            {"id": "m2", "type": "model", "assetId": "bad id!"},
            {"id": "m3", "type": "model", "assetId": 5},
            {"id": "ok", "type": "cube"}]})
        self.assertEqual([o["id"] for o in c["objects"]], ["ok"])

    def test_asset_id_not_kept_on_other_types(self):
        c = clean_scene({"objects": [{"id": "a", "type": "cube", "assetId": "itm_x"}]})
        self.assertNotIn("assetId", c["objects"][0])

    # ---------- Explorer: foldere + locked ----------
    def test_folders_and_locked_roundtrip(self):
        c = clean_scene({"objects": [
            {"id": "a", "type": "cube", "folderId": "f2", "locked": True},
            {"id": "b", "type": "cube"}],
            "folders": [{"id": "f1", "name": "Level 1"}, {"id": "f2", "name": "Walls", "parentId": "f1"}]})
        self.assertEqual(c["folders"], [{"id": "f1", "name": "Level 1"}, {"id": "f2", "name": "Walls", "parentId": "f1"}])
        self.assertEqual(c["objects"][0]["folderId"], "f2")
        self.assertIs(c["objects"][0]["locked"], True)
        self.assertNotIn("folderId", c["objects"][1])

    def test_old_scene_without_folders_unchanged(self):
        c = clean_scene({"objects": [{"id": "a", "type": "cube"}]})
        self.assertNotIn("folders", c)

    def test_unknown_folder_ref_is_dropped_object_kept(self):
        c = clean_scene({"objects": [{"id": "a", "type": "cube", "folderId": "nope"}], "folders": []})
        self.assertEqual(len(c["objects"]), 1)
        self.assertNotIn("folderId", c["objects"][0])
        self.assertEqual(c["folders"], [])

    def test_folder_cycles_and_bad_parents_are_cut(self):
        c = clean_scene({"objects": [], "folders": [
            {"id": "a", "name": "A", "parentId": "b"}, {"id": "b", "name": "B", "parentId": "a"},
            {"id": "c", "name": "C", "parentId": "ghost"}, {"id": "d", "name": "D", "parentId": "d"}]})
        by = {f["id"]: f for f in c["folders"]}
        # ciclul a<->b se rupe printr-o singura legatura: a devine radacina, b ramane copilul ei (fara ciclu)
        self.assertNotIn("parentId", by["a"])
        self.assertEqual(by["b"]["parentId"], "a")
        self.assertNotIn("parentId", by["c"])   # parinte inexistent
        self.assertNotIn("parentId", by["d"])   # propriul parinte

    def test_folder_abuse_rejected_or_cleaned(self):
        with self.assertRaises(ValueError):
            clean_scene({"objects": [], "folders": "x"})
        with self.assertRaises(ValueError):
            clean_scene({"objects": [], "folders": [{"id": f"f{i}"} for i in range(201)]})
        c = clean_scene({"objects": [], "folders": [{"id": "a", "name": "x" * 500}, {"id": "a", "name": "dup"}, {"id": "bad id!"}, 5]})
        self.assertEqual(len(c["folders"]), 1)
        self.assertEqual(len(c["folders"][0]["name"]), 64)


    # ---------- Properties: material / transparency / attributes ----------
    def test_material_transparency_attributes(self):
        c = clean_scene({"objects": [
            {"id": "a", "type": "cube", "material": "metal", "transparency": 0.25, "attributes": {"hp": 50, "boss": True, "tag": "x" * 500}},
            {"id": "b", "type": "cube", "material": "lava", "transparency": 7, "attributes": {"1bad": 1, "ok_name": "v", "evil": {"x": 1}, "nan": float("nan")}},
            {"id": "c", "type": "cube"}]})
        a, b, c3 = c["objects"]
        self.assertEqual((a["material"], a["transparency"]), ("metal", 0.25))
        self.assertEqual(a["attributes"]["hp"], 50.0)
        self.assertIs(a["attributes"]["boss"], True)
        self.assertEqual(len(a["attributes"]["tag"]), 128)
        self.assertNotIn("material", b)               # material necunoscut se ignora
        self.assertEqual(b["transparency"], 1.0)       # clamp 0..1
        self.assertEqual(b["attributes"], {"ok_name": "v"})
        for k in ("material", "transparency", "attributes"):
            self.assertNotIn(k, c3)                    # scenele vechi raman identice

    def test_attribute_limit_and_runner_parity(self):
        from astran_sandbox.scene_validation import clean_attributes, MAX_ATTRIBUTES
        from astran_sandbox.runner import _scene_attributes, scene_file
        raw = {f"k{i}": i for i in range(40)}
        raw.update({"s": "y" * 300, "b": False, "bad key": 1, "inf": float("inf")})
        self.assertEqual(len(clean_attributes(raw)), MAX_ATTRIBUTES)
        self.assertEqual(clean_attributes(raw), _scene_attributes(raw))
        f = scene_file({"objects": [{"id": "o1", "type": "cube", "attributes": {"hp": 3, "who": "me"}}]})
        self.assertIn("hp", f["source"])


    # ---------- Terrain + Lighting ----------
    def _terrain(self, res=4, **kw):
        n = (res + 1) ** 2
        d = {"res": res, "size": 16, "heights": [0.0] * n, "paint": [0] * n}
        d.update(kw)
        return d

    def test_terrain_roundtrip_and_clamp(self):
        t = self._terrain(heights=[999.0] * 25, paint=[0, 1, 2, 3, 4] + [9] * 20, water=-99)
        c = clean_scene({"objects": [], "terrain": t})["terrain"]
        self.assertEqual(c["res"], 4)
        self.assertTrue(all(h == 60.0 for h in c["heights"]))          # clamp sus
        self.assertEqual(c["paint"][:5], [0, 1, 2, 3, 4])
        self.assertTrue(all(p == 0 for p in c["paint"][5:]))           # material necunoscut => grass
        self.assertEqual(c["water"], -20.0)

    def test_terrain_absent_or_null_means_none(self):
        self.assertNotIn("terrain", clean_scene({"objects": []}))
        self.assertNotIn("terrain", clean_scene({"objects": [], "terrain": None}))

    def test_terrain_bad_structure_is_rejected(self):
        for bad in ("x", self._terrain(res=3), self._terrain(res=65), self._terrain(res=True), self._terrain(size=5),
                    self._terrain(size=1e9), self._terrain(heights=[0.0] * 24), self._terrain(paint=[0] * 3),
                    self._terrain(size=float("nan"))):
            with self.assertRaises(ValueError, msg=repr(bad)[:60]):
                clean_scene({"objects": [], "terrain": bad})
        c = clean_scene({"objects": [], "terrain": self._terrain(heights=["a", None, float("nan")] + [1.0] * 22)})["terrain"]
        self.assertEqual(c["heights"][:3], [0.0, 0.0, 0.0])           # valori invalide => 0, nu respingem scena

    def test_lighting_clamped_and_cleaned(self):
        c = clean_scene({"objects": [], "lighting": {
            "ambient": 9, "sun": -3, "sunElevation": 1, "sunColor": "#ABCDEF", "ambientColor": "red",
            "fog": True, "fogNear": 50, "fogFar": 10, "evil": {"x": 1}}})["lighting"]
        self.assertEqual(c, {"ambient": 2.0, "sun": 0.0, "sunElevation": 5.0, "sunColor": "#abcdef", "fog": True,
                             "fogNear": 50.0, "fogFar": 51.0})
        self.assertNotIn("lighting", clean_scene({"objects": [], "lighting": {"evil": 1}}))
        self.assertNotIn("lighting", clean_scene({"objects": []}))
        with self.assertRaises(ValueError):
            clean_scene({"objects": [], "lighting": [1]})

    def test_new_primitive_types_pass_through(self):
        c = clean_scene({"objects": [{"id": "w", "type": "wedge"}, {"id": "p", "type": "plane"}]})
        self.assertEqual([o["type"] for o in c["objects"]], ["wedge", "plane"])


    # ---------- UI Editor ----------
    def _ui(self, **kw):
        d = {"id": "b1", "type": "button", "name": "Play", "ax": 0.5, "ay": 1, "ox": 0, "oy": -20, "w": 160, "h": 48,
             "color": "#2563EB", "transparency": 0, "radius": 8, "text": "Go", "textColor": "#ffffff", "fontSize": 16, "visible": True,
             "action": {"kind": "none"}}
        d.update(kw)
        return d

    def test_ui_roundtrip_and_absent(self):
        c = clean_scene({"objects": [], "ui": [self._ui()]})["ui"][0]
        self.assertEqual((c["id"], c["type"], c["color"], c["ax"], c["w"], c["action"]), ("b1", "button", "#2563eb", 0.5, 160.0, {"kind": "none"}))
        self.assertNotIn("ui", clean_scene({"objects": []}))
        self.assertNotIn("ui", clean_scene({"objects": [], "ui": None}))
        self.assertEqual(clean_scene({"objects": [], "ui": []})["ui"], [])

    def test_ui_values_are_clamped_and_cleaned(self):
        c = clean_scene({"objects": [], "ui": [self._ui(ax=9, w=1e9, transparency=-4, fontSize=1000, color="javascript:1",
                                                     text="hi\x00\x07there" + "x" * 500, icon="Bad Icon!", name="  ")]})["ui"][0]
        self.assertEqual((c["ax"], c["w"], c["transparency"], c["fontSize"], c["color"]), (1.0, 4000.0, 0.0, 96.0, "#1f2937"))
        self.assertTrue(c["text"].startswith("hithere") and len(c["text"]) == 200)
        self.assertNotIn("icon", c)
        self.assertEqual(c["name"], "Button")

    def test_ui_bad_structure_rejected_bad_elements_dropped(self):
        for bad in ("x", {"a": 1}, [self._ui(id=str(i)) for i in range(201)]):
            with self.assertRaises(ValueError):
                clean_scene({"objects": [], "ui": bad})
        out = clean_scene({"objects": [], "ui": [self._ui(), self._ui(), self._ui(id="x", type="script"), self._ui(id="bad id!"), 5]})["ui"]
        self.assertEqual([e["id"] for e in out], ["b1"])                 # duplicat, tip necunoscut, id invalid, non-dict: aruncate

    def test_ui_parents_and_action_targets_are_repaired(self):
        els = [self._ui(id="f", type="frame", action=None), self._ui(id="c", parentId="f"),
               self._ui(id="orph", parentId="ghost"), self._ui(id="a", type="frame", parentId="b"), self._ui(id="b", type="frame", parentId="a"),
               self._ui(id="notf", parentId="c"),                         # parintele nu e frame
               self._ui(id="t1", action={"kind": "toggle", "target": "f"}), self._ui(id="t2", action={"kind": "hide", "target": "ghost"}),
               self._ui(id="self", action={"kind": "show", "target": "self"}), self._ui(id="r", action={"kind": "respawn"}),
               self._ui(id="evil", action={"kind": "eval", "code": "x"}), self._ui(id="txt", type="text", action={"kind": "leave"})]
        by = {e["id"]: e for e in clean_scene({"objects": [], "ui": els})["ui"]}
        self.assertEqual(by["c"]["parentId"], "f")
        for k in ("orph", "notf"):
            self.assertNotIn("parentId", by[k], k)
        self.assertEqual(sorted("parentId" in by[k] for k in ("a", "b")), [False, True])      # ciclul se rupe printr-o legatura
        self.assertEqual(by["t1"]["action"], {"kind": "toggle", "target": "f"})
        self.assertEqual(by["t2"]["action"], {"kind": "none"})
        self.assertEqual(by["self"]["action"], {"kind": "none"})
        self.assertEqual(by["r"]["action"], {"kind": "respawn"})
        self.assertNotIn("action", by["evil"])                           # actiune necunoscuta: nu se pastreaza
        self.assertNotIn("action", by["txt"])                            # doar butoanele au actiuni


    # ---------- Colaborare asincrona: compare-and-set pe scene_rev ----------
    @staticmethod
    def _match(doc, flt):
        def one(c):
            for k, v in c.items():
                if isinstance(v, dict) and "$exists" in v:
                    if (k in doc) != v["$exists"]: return False
                elif doc.get(k) != v: return False
            return True
        rest = {k: v for k, v in flt.items() if k != "$or"}
        return one(rest) and ("$or" not in flt or any(one(c) for c in flt["$or"]))

    def test_scene_rev_filter_shapes(self):
        from astran_sandbox.scene_validation import scene_rev_filter
        self.assertEqual(scene_rev_filter("g", None), {"game_id": "g"})
        self.assertEqual(scene_rev_filter("g", 5)["$or"], [{"scene_rev": 5}])
        self.assertIn({"scene_rev": {"$exists": False}}, scene_rev_filter("g", 0)["$or"])
        self.assertNotIn({"scene_rev": {"$exists": False}}, scene_rev_filter("g", 5)["$or"])

    def test_two_collaborators_second_write_conflicts(self):
        from astran_sandbox.scene_validation import scene_rev_filter
        doc = {"game_id": "g", "scene_rev": 3, "scene": "base"}
        a = scene_rev_filter("g", 3); b = scene_rev_filter("g", 3)            # amandoi au deschis scena la revizia 3
        self.assertTrue(self._match(doc, a))
        doc.update(scene="A", scene_rev=doc["scene_rev"] + 1)                  # A salveaza primul
        self.assertFalse(self._match(doc, b))                                  # B primeste 409, nu suprascrie tacut
        self.assertTrue(self._match(doc, scene_rev_filter("g", 4)))            # dupa reincarcare (rev 4) poate salva
        self.assertTrue(self._match(doc, scene_rev_filter("g", None)))         # client vechi: comportament de dinainte

    def test_old_games_without_scene_rev_count_as_revision_zero(self):
        from astran_sandbox.scene_validation import scene_rev_filter
        old = {"game_id": "g", "scene": "x"}                                   # fara scene_rev
        self.assertTrue(self._match(old, scene_rev_filter("g", 0)))
        self.assertFalse(self._match(old, scene_rev_filter("g", 2)))


if __name__ == "__main__":
    unittest.main()