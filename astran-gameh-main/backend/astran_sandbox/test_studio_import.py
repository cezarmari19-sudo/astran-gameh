"""Import de modele (Asset Manager): ce trimite clientul din fisier trece prin validate_parts (autoritatea serverului).
Rulare: cd backend && python3 -m unittest astran_sandbox.test_studio_import"""
import importlib.util, pathlib, sys, types, unittest

try:
    import fastapi, pydantic  # noqa: F401
except ImportError:  # fastapi/pydantic pot lipsi in sandbox: le inlocuim doar daca nu exista
    fa = types.ModuleType("fastapi"); fa.APIRouter = object; fa.Depends = lambda *a, **k: None; fa.HTTPException = Exception
    pd = types.ModuleType("pydantic"); pd.BaseModel = object; pd.Field = lambda *a, **k: None
    sys.modules["fastapi"] = fa; sys.modules["pydantic"] = pd
_dir = pathlib.Path(__file__).parent
pkg = types.ModuleType("astran_sandbox"); pkg.__path__ = [str(_dir)]; sys.modules.setdefault("astran_sandbox", pkg)
spec = importlib.util.spec_from_file_location("astran_sandbox.studio_routes", str(_dir / "studio_routes.py"))
sr = importlib.util.module_from_spec(spec); sys.modules[spec.name] = sr; spec.loader.exec_module(sr)


def part(pid, t="cube", parent="root", **kw):
    d = dict(id=pid, name=pid, type=t, parent=parent, x=0, y=0, z=0, rx=0, ry=0, rz=0, sx=1, sy=1, sz=1, color="#ff0000", material="matte", opacity=1, visible=True)
    d.update(kw)
    return d


ROOT = part("root", "group", None)


class ImportValidationTests(unittest.TestCase):
    def test_exported_model_roundtrips(self):
        parts = [ROOT, part("body"), part("wheel", "cylinder")]
        out = sr.validate_parts(parts)
        self.assertEqual([p["id"] for p in out], ["root", "body", "wheel"])
        self.assertEqual(sr.shape_count(out), 2)

    def test_fields_not_whitelisted_are_dropped(self):
        evil = part("body", owner_id="victim", model_id="model_x", **{"__proto__": {"admin": True}}, script="os.execute('x')")
        out = sr.validate_parts([ROOT, evil])
        self.assertEqual(set(out[1]) - {"mesh"}, {"id", "name", "type", "parent", "x", "y", "z", "rx", "ry", "rz", "sx", "sy", "sz", "color", "material", "opacity", "visible"})

    def test_unknown_types_and_structure_are_rejected(self):
        for bad, msg in (
            ([ROOT, part("s", "script")], "Unknown part type"),
            ([ROOT, part("a"), part("a")], "Duplicate"),
            ([part("body")], "root"),
            ([ROOT, part("a", parent="ghost")], "Invalid parent"),
            ([ROOT, part("a", "cube"), part("b", parent="a")], "Invalid parent"),       # parintele nu e grup
            ([ROOT, part("g1", "group", "g2"), part("g2", "group", "g1")], "root|hierarchy|parent"),
            ([ROOT, 5], "Invalid part"),
            ([], "no parts"),
            ("x", "no parts"),
        ):
            with self.assertRaisesRegex(ValueError, msg, msg=repr(bad)[:50]):
                sr.validate_parts(bad)

    def test_part_limit(self):
        parts = [ROOT] + [part(f"p{i}") for i in range(sr.MAX_PARTS)]   # 1 + MAX_PARTS > MAX_PARTS
        with self.assertRaisesRegex(ValueError, "Too many parts"):
            sr.validate_parts(parts)
        sr.validate_parts([ROOT] + [part(f"p{i}") for i in range(sr.MAX_PARTS - 1)])

    def test_values_are_clamped_not_trusted(self):
        out = sr.validate_parts([ROOT, part("a", x=1e12, sx=-5, opacity=float("nan"), color="javascript:alert(1)", material="lava", name="x" * 500)])[1]
        self.assertEqual(out["x"], 1000)
        self.assertGreater(out["sx"], 0)
        self.assertEqual(out["opacity"], 1.0)
        self.assertEqual(out["color"], "#cccccc")
        self.assertEqual(out["material"], "matte")
        self.assertEqual(len(out["name"]), sr.MAX_NAME_CHARS)

    def test_oversized_mesh_is_rejected(self):
        big = {"v": [0.0] * (3 * (sr.MAX_MESH_VERTS + 1)), "f": [[0, 1, 2]]}
        with self.assertRaises(ValueError):
            sr.validate_parts([ROOT, part("m", "mesh", mesh=big)])


if __name__ == "__main__":
    unittest.main()
