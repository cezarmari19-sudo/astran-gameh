// node --experimental-strip-types --test src/studio/sceneTree.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRows, addFolder, renameFolder, renameObject, moveObjects, moveFolder, deleteFolder,
  setLocked, reorderObject, ancestorFolderIds, descendantFolderIds, objectLabel,
} from "./sceneTree.ts";

const obj = (id: string, extra: any = {}) => ({ id, type: "cube", x: 0, y: 0, z: 0, color: "#fff", scale: 1, ...extra });
const base = () => ({ objects: [obj("a"), obj("b"), obj("c")], sky: "#000", ground: "#111" }) as any;
const ids = (rows: any[]) => rows.map(r => `${r.kind[0]}:${r.id}@${r.depth}`);

test("scena veche fara folder: lista plata, aceeasi ordine", () => {
  assert.deepEqual(ids(buildRows(base(), new Set(), "")), ["o:a@0", "o:b@0", "o:c@0"]);
});

test("foldere imbricate, expand/collapse si numarare descendenti", () => {
  let s = base();
  s = addFolder(s, "f1", "Level");
  s = addFolder(s, "f2", "Walls", "f1");
  s = moveObjects(s, ["a"], "f2");
  s = moveObjects(s, ["b"], "f1");
  assert.deepEqual(ids(buildRows(s, new Set(), "")), ["f:f1@0", "o:c@0"]);
  assert.equal((buildRows(s, new Set(), "")[0] as any).count, 2);
  assert.deepEqual(ids(buildRows(s, new Set(["f1", "f2"]), "")), ["f:f1@0", "f:f2@1", "o:a@2", "o:b@1", "o:c@0"]);
});

test("cautarea e plata si ignora majuscule", () => {
  let s = renameObject(base(), "b", "Big Tower");
  s = addFolder(s, "f1", "towers");
  assert.deepEqual(ids(buildRows(s, new Set(), "TOWER")), ["f:f1@0", "o:b@0"]);
});

test("moveObjects: folder inexistent e ignorat, null readuce in radacina", () => {
  const s = base();
  assert.equal(moveObjects(s, ["a"], "nope"), s);
  const s2 = moveObjects(addFolder(s, "f1", "F"), ["a"], "f1");
  assert.equal(s2.objects[0].folderId, "f1");
  assert.equal("folderId" in moveObjects(s2, ["a"], null).objects[0], false);
});

test("moveFolder respinge ciclul (in sine / in descendent)", () => {
  let s = addFolder(addFolder(addFolder(base(), "f1", "1"), "f2", "2", "f1"), "f3", "3", "f2");
  assert.equal(moveFolder(s, "f1", "f1"), s);
  assert.equal(moveFolder(s, "f1", "f3"), s);
  const ok = moveFolder(s, "f3", "f1");
  assert.equal(ok.folders!.find((f: any) => f.id === "f3")!.parentId, "f1");
  assert.deepEqual([...descendantFolderIds(s, "f1")].sort(), ["f1", "f2", "f3"]);
});

test("deleteFolder NU sterge continutul: urca la parinte", () => {
  let s = addFolder(addFolder(base(), "f1", "1"), "f2", "2", "f1");
  s = moveObjects(s, ["a"], "f2");
  const d = deleteFolder(s, "f2");
  assert.equal(d.objects.length, 3);
  assert.equal(d.objects[0].folderId, "f1");
  const d2 = deleteFolder(d, "f1");
  assert.equal(d2.objects.length, 3);
  assert.equal("folderId" in d2.objects[0], false);
  assert.deepEqual(d2.folders, []);
});

test("lock / unlock, rename, reordonare doar in acelasi folder", () => {
  let s = setLocked(base(), ["a", "b"], true);
  assert.equal(s.objects[0].locked, true);
  assert.equal("locked" in setLocked(s, ["a"], false).objects[0], false);
  assert.equal(renameObject(base(), "a", "  ").objects[0].name, undefined);
  let t = moveObjects(addFolder(base(), "f1", "F"), ["b"], "f1");   // a(root) b(f1) c(root)
  assert.deepEqual(reorderObject(t, "a", 1).objects.map((o: any) => o.id), ["c", "b", "a"]); // sare peste b (alt folder)
  assert.equal(reorderObject(t, "a", -1), t);
});

test("ancestorFolderIds + etichete implicite", () => {
  let s = moveObjects(addFolder(addFolder(base(), "f1", "1"), "f2", "2", "f1"), ["a"], "f2");
  assert.deepEqual(ancestorFolderIds(s, "a"), ["f2", "f1"]);
  assert.equal(objectLabel({ id: "x", type: "spawn", spawnKind: "checkpoint" } as any), "Checkpoint");
  assert.equal(renameFolder(s, "f1", "").folders![0].name, "1");
});

test("date murdare din server (parinte ciclic) nu blocheaza afisarea: ambele foldere devin radacina", () => {
  const s: any = { ...base(), folders: [{ id: "x", name: "X", parentId: "y" }, { id: "y", name: "Y", parentId: "x" }] };
  assert.deepEqual(ids(buildRows(s, new Set(), "")), ["f:x@0", "f:y@0", "o:a@0", "o:b@0", "o:c@0"]);
});
