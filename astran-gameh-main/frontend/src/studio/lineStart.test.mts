import test from "node:test";
import assert from "node:assert/strict";
import { lineStart } from "./lineStart.ts";

test("inceputul liniei, cu limite", () => {
  assert.equal(lineStart("ab\ncd\nef", 1), 0);
  assert.equal(lineStart("ab\ncd\nef", 3), 6);
  assert.equal(lineStart("ab\ncd", 99), 3);
});
