import test from "node:test";
import assert from "node:assert/strict";
import { boxFor, insideFootprint, slide } from "./collision.ts";

const wall = (extra: any = {}) => ({ type: "cube", x: 0, y: 0, z: 0, scale: 1, sx: 10, sy: 2, sz: 1, ...extra });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test("nerotit: ca inainte", () => {
  assert.deepEqual(boxFor(wall()), { minX: -5, maxX: 5, minY: 0, maxY: 2, minZ: -0.5, maxZ: 0.5 });
});
test("90 de grade pe verticala schimba latimea cu adancimea", () => {
  const b = boxFor(wall({ ry: 90 }));
  near(b.maxX, 0.5); near(b.maxZ, 5); assert.equal(b.obb, undefined);
});
test("placa ridicata la 90 de grade devine inalta", () => {
  const b = boxFor(wall({ rz: 90 }));
  near(b.maxY - b.minY, 10); near(b.maxX - b.minX, 2);
});
test("perete la 45 de grade: colturile cutiei mari raman libere", () => {
  const b = boxFor(wall({ ry: 45 }));
  assert.ok(b.obb);
  assert.equal(insideFootprint(b, 3, -3), true);
  assert.equal(insideFootprint(b, 3, 3), false);
  const free = { x: 3, z: 3 };
  assert.deepEqual(slide(b, free, free, 0.35), free);
});
test("la impact te opresti, fara sa treci prin perete", () => {
  const b = boxFor(wall({ ry: 45 }));
  const out = slide(b, { x: -1, z: -1 }, { x: -0.2, z: -0.2 }, 0.35);
  near(out.x, -1); near(out.z, -1);
});
test("inclinat (rampa la 20 de grade): comportamentul vechi", () => {
  assert.deepEqual(boxFor(wall({ rx: 20 })), boxFor(wall()));
});
