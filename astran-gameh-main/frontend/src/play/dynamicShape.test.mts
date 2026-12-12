import test from "node:test";
import assert from "node:assert/strict";
import { dynamicHalfExtents } from "./dynamicShape.ts";

test("cutia urmeaza scalarea pe fiecare axa", () => {
  assert.deepEqual(dynamicHalfExtents({ type: "cube", scale: 2, sx: 3 }), { x: 3, y: 1, z: 1 });
  assert.deepEqual(dynamicHalfExtents({ type: "model", scale: 1, ex: 4, ey: 2, ez: 2 }), { x: 2, y: 1, z: 1 });
});
