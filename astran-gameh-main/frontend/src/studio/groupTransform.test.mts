import test from "node:test";
import assert from "node:assert/strict";
import { pivotOf, rotateGroup, scaleGroup, centerOf } from "./groupTransform.ts";

const a = { id: "a", x: 0, y: 0, z: 0, scale: 1 };
const b = { id: "b", x: 4, y: 0, z: 0, scale: 1 };
const keep = () => ({ rx: 0, ry: 90, rz: 0 });

test("pivotul: centrul selectiei sau primul obiect", () => {
  assert.deepEqual(pivotOf([a, b], a, "center"), { x: 2, y: 0.5, z: 0 });
  assert.deepEqual(pivotOf([a, b], b, "first"), { x: 4, y: 0.5, z: 0 });
});
test("rotire in jurul pivotului comun", () => {
  const r = rotateGroup([a, b], { x: 2, y: 0.5, z: 0 }, "y", 90, keep);
  assert.deepEqual([r.get("a")!.x, r.get("a")!.z, r.get("b")!.x, r.get("b")!.z], [2, 2, 2, -2]);
  assert.equal(r.get("a")!.y, 0);
});
test("un singur obiect nu se muta cand il rotesti pe X", () => {
  const r = rotateGroup([a], centerOf(a), "x", 90, keep).get("a")!;
  assert.deepEqual([r.x, r.y, r.z], [0, 0, 0]);
});
test("scalare de grup: distantele si marimile cresc impreuna", () => {
  const r = scaleGroup([a, b], { x: 2, y: 0.5, z: 0 }, 2, 0);
  assert.deepEqual(r.get("a"), { x: -2, y: -0.5, z: 0, scale: 2 });
  assert.equal(r.get("b")!.x, 6);
});
test("factorul e limitat pentru tot grupul", () => {
  const r = scaleGroup([a, { ...b, scale: 0.1 }], { x: 0, y: 0, z: 0 }, 0.01, 0);
  assert.equal(r.get("a")!.scale, 0.5);
  assert.equal(r.get("b")!.scale, 0.05);
});
