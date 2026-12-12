import test from "node:test";
import assert from "node:assert/strict";
import { copyObjects, pasteObjects } from "./clipboard.ts";

const obj = (id: string) => ({ id, type: "cube", x: 0, y: 0, z: 0, color: "#fff", scale: 1, initial: true, attributes: { a: 1 } });
const scene = { objects: [obj("a"), obj("b")], sky: "#000", ground: "#000" };
let n = 0;
const id = () => `n${n++}`;

test("paste: id nou, decalat, fara initial, originalul neschimbat", () => {
  const r = pasteObjects(scene, copyObjects(scene, ["a", "b"]), id);
  assert.equal(r.scene.objects.length, 4);
  assert.equal(r.ids.length, 2);
  assert.equal(r.scene.objects[2].x, 1);
  assert.equal(r.scene.objects[2].initial, undefined);
  assert.equal(scene.objects.length, 2);
});

test("paste respecta limita de 1000", () => {
  const full = { ...scene, objects: Array.from({ length: 999 }, (_, i) => obj(`o${i}`)) };
  assert.equal(pasteObjects(full, [obj("x"), obj("y")], id).scene.objects.length, 1000);
});
