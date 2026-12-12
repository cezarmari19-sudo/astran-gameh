import test from "node:test";
import assert from "node:assert/strict";
import { groupObjects, ungroupFolder, objectIdsIn, pickSelection } from "./sceneTree.ts";

const scene = { objects: [{ id: "a" }, { id: "b" }, { id: "c" }], folders: [] } as any;

test("grupare, selectare continut si degrupare fara pierderi", () => {
  const g = groupObjects(scene, ["a", "b"], "g1");
  assert.deepEqual(objectIdsIn(g, "g1"), ["a", "b"]);
  const u = ungroupFolder(g, "g1");
  assert.equal(u.folders!.length, 0);
  assert.equal(u.objects.length, 3);
  assert.equal(u.objects[0].folderId, undefined);
});

test("click: intai grupul, apoi obiectul; folderul simplu nu grupeaza", () => {
  const g = groupObjects(scene, ["a", "b"], "grp_1");
  assert.deepEqual(pickSelection(g, "a", []), ["a", "b"]);
  assert.deepEqual(pickSelection(g, "a", ["a", "b"]), ["a"]);
  assert.deepEqual(pickSelection(groupObjects(scene, ["a", "b"], "fld_1"), "a", []), ["a"]);
});
