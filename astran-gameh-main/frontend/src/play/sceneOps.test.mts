import test from "node:test";
import assert from "node:assert/strict";
import { patchState, sceneBoxes, baseY } from "./sceneOps.ts";

const st = (extra: any = {}) => ({ destroyed: false, obj: { id: "a", type: "cube", x: 1, y: 0, z: 0, color: "#fff", scale: 1, sx: 4, ry: 45, ...extra } }) as any;

test("culoarea nu strica forma si nu atinge fizica", () => {
  const c = patchState(st(), { op: "set", color: "#f00" });
  assert.deepEqual([c.next.obj.color, c.next.obj.sx, c.next.obj.ry, c.physics, c.recolor], ["#f00", 4, 45, false, true]);
});
test("mutarea pastreaza scalarea si rotatia; Size devine uniform", () => {
  assert.equal(patchState(st(), { op: "set", y: 5 }).next.obj.sx, 4);
  const s = patchState(st(), { op: "set", scale: 2 }).next.obj;
  assert.deepEqual([s.scale, s.sx], [2, undefined]);
});
test("destroy, revive si cutiile de coliziune", () => {
  const dead = patchState(st(), { op: "destroy" }).next;
  assert.equal(patchState(dead, { op: "set", x: 9 }).next, dead);
  const back = patchState(dead, { op: "create", x: 7, type: "sphere" }).next;
  assert.deepEqual([back.destroyed, back.obj.x, back.obj.type, back.obj.sx], [false, 7, "cube", 4]);
  const loose = patchState(st(), { op: "set", anchored: false }).next;
  const ghost = patchState(st(), { op: "set", collide: false }).next;
  assert.equal(sceneBoxes([dead, loose, ghost, st()], o => o.id).length, 1);
  assert.equal(baseY(3, st({ scale: 2 }).obj), 2);
});
