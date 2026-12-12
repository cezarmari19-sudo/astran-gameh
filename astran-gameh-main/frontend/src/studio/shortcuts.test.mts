import test from "node:test";
import assert from "node:assert/strict";
import { shortcutFor } from "./shortcuts.ts";

test("scurtaturile editorului", () => {
  assert.equal(shortcutFor({ key: "s", ctrlKey: true }, true), "save");
  assert.equal(shortcutFor({ key: "Delete" }, false), "delete");
  assert.equal(shortcutFor({ key: "Escape" }, false), "deselect");
  assert.equal(shortcutFor({ key: "f" }, false), "focus");
});
test("nu sterge obiecte cand scrii intr-un camp", () => {
  assert.equal(shortcutFor({ key: "Backspace" }, true), null);
  assert.equal(shortcutFor({ key: "d", ctrlKey: true }, false), null);
});
