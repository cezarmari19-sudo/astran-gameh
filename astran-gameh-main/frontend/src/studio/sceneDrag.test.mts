import test from "node:test";
import assert from "node:assert/strict";
import { movePatch, scalePatch, moveMany, nextSnap, snapStep, DEFAULT_SNAP } from "./sceneDrag.ts";

const o = { x: 0.3, y: 0, z: 0, scale: 2 };

test("mutare cu snapping pe deplasare", () => {
  assert.deepEqual(movePatch(o, { x: 0.74 }, 0.5), { x: 0.8 });
  assert.deepEqual(movePatch(o, { x: 0.74 }, 0), { x: 1.04 });
});

test("scalare pe axa si uniforma, niciodata sub minim", () => {
  assert.deepEqual(scalePatch(o, "y", 1.52, 0.1), { sy: 1.5 });
  assert.deepEqual(scalePatch(o, null, -3, 0.1), { scale: 0.05 });
});

test("grupul se muta impreuna, restul raman pe loc", () => {
  const all = [{ ...o, id: "a" }, { ...o, id: "b", x: 5 }, { ...o, id: "c" }];
  assert.deepEqual(moveMany(all, all.slice(0, 2), { x: 1 }, 0.5).map(v => v.x), [1.3, 6, 0.3]);
});

test("treptele de snapping se rotesc si pornesc de la valorile vechi", () => {
  assert.equal(snapStep(DEFAULT_SNAP, "move"), 0.5);
  assert.equal(snapStep(DEFAULT_SNAP, "rotate"), 15);
  assert.equal(nextSnap(4), 0);
});
