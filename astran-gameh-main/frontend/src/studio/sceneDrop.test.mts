import test from "node:test";
import assert from "node:assert/strict";
import { dropOn } from "./sceneDrop.ts";
import { buildRows } from "./sceneTree.ts";

const obj = (id: string, extra: any = {}) => ({ id, type: "cube", x: 0, y: 0, z: 0, color: "#fff", scale: 1, ...extra });
const base = () => ({ objects: [obj("a"), obj("b"), obj("c")], folders: [{ id: "f", name: "F" }], sky: "#000", ground: "#111" }) as any;
const get = (s: any, id: string) => s.objects.find((o: any) => o.id === id);

test("obiect peste obiect = copil; peste radacina = desprins", () => {
  const s = dropOn(base(), { kind: "object", ids: ["b"] }, { kind: "object", id: "a" });
  assert.equal(get(s, "b").parentId, "a");
  assert.equal(get(dropOn(s, { kind: "object", ids: ["b"] }, { kind: "root" }), "b").parentId, undefined);
});
test("ciclurile si drop peste el insusi nu schimba nimic", () => {
  const s = dropOn(base(), { kind: "object", ids: ["b"] }, { kind: "object", id: "a" });
  assert.equal(dropOn(s, { kind: "object", ids: ["a"] }, { kind: "object", id: "b" }), s);
  assert.equal(dropOn(s, { kind: "object", ids: ["a"] }, { kind: "object", id: "a" }), s);
});
test("parintele mutat in folder isi ia copiii", () => {
  let s = dropOn(base(), { kind: "object", ids: ["b"] }, { kind: "object", id: "a" });
  s = dropOn(s, { kind: "object", ids: ["a"] }, { kind: "folder", id: "f" });
  assert.equal(get(s, "a").folderId, "f");
  assert.equal(get(s, "b").folderId, "f");
  assert.equal(get(s, "b").parentId, "a");
});
test("arborele arata copiii indentati si ii poate inchide", () => {
  const s = dropOn(base(), { kind: "object", ids: ["c"] }, { kind: "object", id: "a" });
  const rows = (open: string[]) => buildRows(s, new Set(open), "").filter(r => r.kind === "object").map(r => `${r.id}@${r.depth}`);
  assert.deepEqual(rows([]), ["a@0", "c@1", "b@0"]);
  assert.deepEqual(rows(["closed:a"]), ["a@0", "b@0"]);
});
