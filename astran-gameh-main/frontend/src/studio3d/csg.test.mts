import test from "node:test";
import assert from "node:assert/strict";
import { booleanMesh, isSolidMesh } from "./csg.ts";
import { cubeMesh, planeMesh, sphereMesh, cylinderMesh, coneMesh, torusMesh, signedVolume } from "./meshData.ts";

const moved = (m: any, x: number, y = 0, z = 0) => ({ f: m.f, v: m.v.map((c: number, i: number) => c + [x, y, z][i % 3]) });
const vol = (r: any) => { assert.equal(r.ok, true, r.error); return signedVolume(r.mesh); };
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-2, `${a} != ${b}`);

test("union si subtract pe doua cuburi suprapuse pe jumatate", () => {
  near(vol(booleanMesh(cubeMesh(), [moved(cubeMesh(), 0.5)], "union")), 1.5);
  near(vol(booleanMesh(cubeMesh(), [moved(cubeMesh(), 0.5)], "subtract")), 0.5);
});
test("gaura printr-un cub, apoi a doua operatie pe rezultat", () => {
  const rod = { f: cubeMesh().f, v: cubeMesh().v.map((c, i) => c * (i % 3 === 1 ? 2 : 0.5)) };
  const first: any = booleanMesh(cubeMesh(), [rod], "subtract");
  near(vol(first), 0.75);
  assert.equal(isSolidMesh(first.mesh), true);
  near(vol(booleanMesh(first.mesh, [moved(cubeMesh(), 2)], "union")), 1.75);
});
test("primitivele din Studio sunt acceptate, planul nu", () => {
  for (const m of [sphereMesh(), cylinderMesh(), coneMesh(), torusMesh()]) assert.equal(isSolidMesh(m), true);
  assert.ok(vol(booleanMesh(cubeMesh(), [moved(sphereMesh(), 0.5, 0.5, 0.5)], "subtract")) < 1);
  assert.equal(booleanMesh(cubeMesh(), [planeMesh()], "union").ok, false);
});
test("rezultat gol", () => {
  const big = { f: cubeMesh().f, v: cubeMesh().v.map(c => c * 3) };
  assert.equal(booleanMesh(cubeMesh(), [big], "subtract").ok, false);
});
