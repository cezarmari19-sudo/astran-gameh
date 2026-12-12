import test from "node:test";
import assert from "node:assert/strict";
import { cameraMoveFor, wheelDolly } from "./webInput.ts";

test("tastele misca camera doar in afara campurilor si fara Ctrl", () => {
  assert.equal(cameraMoveFor({ code: "KeyD" }), "right");
  assert.equal(cameraMoveFor({ code: "KeyD", ctrlKey: true }), null);
  assert.equal(cameraMoveFor({ code: "Space", target: { tagName: "INPUT" } }), null);
});

test("rotita: sus = inainte, limitata", () => {
  assert.equal(wheelDolly(-100), 1);
  assert.equal(wheelDolly(10000), -3);
});
