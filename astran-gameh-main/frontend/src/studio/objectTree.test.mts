import test from "node:test";
import assert from "node:assert/strict";
import { linkTo, unlink, withDescendants, orbit } from "./objectTree.ts";

const s = { objects: [{ id: "a" }, { id: "b" }, { id: "c" }] } as any;

test("legare, mutare impreuna, fara cicluri, dezlegare", () => {
  const t = linkTo(linkTo(s, "a", ["b"]), "b", ["c"]);
  assert.deepEqual(withDescendants(t.objects, [t.objects[0]]).map(o => o.id), ["a", "b", "c"]);
  assert.equal(linkTo(t, "c", ["a"]).objects[0].parentId, undefined);
  assert.equal(unlink(t, ["b"]).objects[1].parentId, undefined);
});

test("copilul orbiteaza in jurul parintelui", () => {
  const c = { x: 1, y: 0, z: 1 };
  assert.deepEqual(orbit({ x: 3, y: 5, z: 1 }, c, "y", 90), { x: 1, y: 5, z: -1 });
  assert.deepEqual(orbit({ x: 1, y: 2, z: 1 }, c, "x", 90), { x: 1, y: 0, z: 3 });
});
