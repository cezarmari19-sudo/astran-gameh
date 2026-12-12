import test from "node:test";
import assert from "node:assert/strict";
import { parseObj, looksLikeObj } from "./objImport.ts";

const tri = "# t\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 9 9 9\nf 1/1/1 2/2/2 3//3\n";
const mesh = (r: any) => r.parts[1].mesh;

test("citeste fetele, ignora vertexurile nefolosite si centreaza", () => {
  const r = parseObj(tri);
  assert.equal(r.ok, true);
  assert.deepEqual(mesh(r), { v: [-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0], f: [[0, 1, 2]] });
});
test("indici negativi si modele uriase (mm) scalate la 4", () => {
  const r: any = parseObj("v 0 0 0\nv 1000 0 0\nv 0 500 0\nf -3 -2 -1");
  assert.deepEqual(mesh(r).v.slice(0, 3), [-2, -1, 0]);
  assert.equal(r.parts[1].y, 1);
});
test("erori clare", () => {
  assert.equal(parseObj("v 0 0 0\nf 1 2 3").ok, false);
  assert.equal(parseObj("v 0 0 0").ok, false);
  assert.equal(looksLikeObj(tri), true);
  assert.equal(looksLikeObj('{"format":"astran-model"}'), false);
});
