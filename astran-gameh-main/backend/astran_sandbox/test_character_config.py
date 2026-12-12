"""Avatar Editor: validarea configuratiei de personaj. Rulare: cd backend && python3 -m unittest astran_sandbox.test_character_config"""
import importlib.util, pathlib, sys, types, unittest

_dir = pathlib.Path(__file__).parent
pkg = types.ModuleType("astran_sandbox"); pkg.__path__ = [str(_dir)]; sys.modules.setdefault("astran_sandbox", pkg)
spec = importlib.util.spec_from_file_location("astran_sandbox.character_config", str(_dir / "character_config.py"))
C = importlib.util.module_from_spec(spec); sys.modules[spec.name] = C; spec.loader.exec_module(C)
acc = lambda **kw: {**dict(id="hat", type="cube", parent="head", x=0, y=1, z=0, sx=0.5, sy=0.2, sz=0.5, color="#FF0000"), **kw}


class CharacterConfigTests(unittest.TestCase):
    def test_empty_and_defaults_are_dropped(self):
        self.assertEqual(C.clean_character_config(None), {})
        self.assertEqual(C.clean_character_config({}), {})
        self.assertEqual(C.clean_character_config({"scale": 1, "sx": 1.0, "sy": 1, "sz": 1, "colors": {}, "hidden": [], "accessories": []}), {})

    def test_roundtrip_and_clamp(self):
        c = C.clean_character_config({"scale": 9, "sx": 0.1, "sy": 1.5, "colors": {"torso": "#ABCDEF", "bad key!": "#fff", "head": "red"},
                                      "hidden": ["leg", "leg", "x y"], "accessories": [acc(x=99, sx=0, color="nope")]})
        self.assertEqual((c["scale"], c["sx"], c["sy"]), (2.5, 0.5, 1.5))
        self.assertEqual(c["colors"], {"torso": "#abcdef"})
        self.assertEqual(c["hidden"], ["leg"])
        a = c["accessories"][0]
        self.assertEqual((a["x"], a["sx"], a["color"], a["parent"]), (3.0, 0.05, "#cccccc", "head"))

    def test_structure_abuse_rejected(self):
        for bad in ("x", [1], {"colors": "x"}, {"hidden": "x"}, {"accessories": "x"},
                    {"accessories": [acc(id=f"a{i}") for i in range(C.MAX_ACCESSORIES + 1)]},
                    {"colors": {f"p{i}": "#ffffff" for i in range(C.MAX_OVERRIDES + 1)}},
                    {"hidden": [f"p{i}" for i in range(C.MAX_OVERRIDES + 1)]}):
            with self.assertRaises(ValueError, msg=repr(bad)[:50]):
                C.clean_character_config(bad)

    def test_bad_accessories_are_dropped_not_trusted(self):
        out = C.clean_character_config({"accessories": [acc(), acc(), acc(id="s", type="script"), acc(id="bad id"), acc(id="n", x=float("nan")), 5,
                                                         acc(id="p", parent="../../x"), acc(id="ok", type="sphere")]})["accessories"]
        self.assertEqual([a["id"] for a in out], ["hat", "n", "p", "ok"])      # duplicat, tip necunoscut, id invalid, non-dict: aruncate
        by = {a["id"]: a for a in out}
        self.assertEqual(by["n"]["x"], 0.0)                                    # NaN => 0
        self.assertNotIn("parent", by["p"])                                    # parinte invalid se taie
        self.assertEqual(set(by["ok"]), {"id", "type", "x", "y", "z", "sx", "sy", "sz", "color", "parent"})

    def test_unknown_fields_never_pass(self):
        self.assertEqual(C.clean_character_config({"script": "os.execute()", "model_id": "shop_x", "__proto__": {}}), {})


if __name__ == "__main__":
    unittest.main()
