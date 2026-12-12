import test from "node:test";
import assert from "node:assert/strict";
import { modelToObjects } from "./insertModel.ts";

const part = (id: string, type: string, parent: string | null, extra: any = {}) =>
  ({ id, type, parent, x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1, color: "#ff0000", ...extra });
const root = part("root", "group", null);
let n = 0;
const run = (parts: any[]) => modelToObjects(parts, { x: 10, z: 0 }, "f", () => `n${n++}`);

test("pozitii, marimi si baza pe sol", () => {
  const r: any = run([root, part("a", "cube", "root", { y: 0.5 }), part("b", "sphere", "root", { y: 1.5 })]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.objects.map((o: any) => [o.x, o.y, o.folderId]), [[10, 0, "f"], [10, 1.084, "f"]]);
  assert.equal(r.objects[1].sy, 0.833);
});
test("grup rotit: pozitia si rotatia se compun", () => {
  const r: any = run([root, part("g", "group", "root", { ry: 90 }), part("a", "cube", "g", { x: 2 })]);
  assert.deepEqual([r.objects[0].x, r.objects[0].z, r.objects[0].ry], [10, -2, 90]);
});
test("refuza mesh si piesele ascunse nu apar", () => {
  assert.equal(run([root, part("m", "mesh", "root")]).ok, false);
  const r: any = run([root, part("a", "cube", "root"), part("h", "mesh", "root", { visible: false })]);
  assert.equal(r.objects.length, 1);
});
