import test from "node:test";
import assert from "node:assert/strict";
import { clampSide, splitHeight, clampPanel, PANEL_MIN, isWideLayout } from "./panelSize.ts";

test("inaltimea panoului ramane in limite", () => {
  assert.equal(clampPanel(50, 800), PANEL_MIN);
  assert.equal(clampPanel(9999, 800), 480);
  assert.equal(clampPanel(NaN, 800), 300);
  assert.equal(clampPanel(300, 100), PANEL_MIN);
});

test("andocare laterala doar pe ecrane late", () => {
  assert.ok(isWideLayout(1280, 800));
  assert.ok(!isWideLayout(390, 844));
  assert.ok(!isWideLayout(1024, 1366));
});

test("latimea coloanei laterale si impartirea inaltimii", () => {
  assert.equal(clampSide(10, 1280), 260);
  assert.equal(clampSide(9999, 1280), 576);
  assert.equal(clampSide(NaN, 1280), 320);
  assert.equal(splitHeight(600, 3), 200);
  assert.equal(splitHeight(600, 0), 600);
});
