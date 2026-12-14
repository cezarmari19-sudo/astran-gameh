// Verificari statice pentru navigarea din Studio (nu inlocuiesc testarea pe dispozitiv).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const editor = readFileSync("app/studio/create.tsx", "utf8");

test("prima salvare nu remonteaza editorul si nu reincarca jocul", () => {
  assert.match(editor, /router\.setParams\(\{ id: gameId \}\)/);
  assert.doesNotMatch(editor, /pathname: "\/studio\/edit\/\[id\]"/);
  assert.match(editor, /editingId === createdId\.current\) return;/);
});

test("Play din Studio revine in editor si avertizeaza la modificari nesalvate", () => {
  assert.match(editor, /from: "studio"/);
  assert.equal(editor.match(/onPress=\{playSaved\}/g)?.length, 2);
  assert.match(readFileSync("app/play/[id].tsx", "utf8"), /from === "studio" && router\.canGoBack\(\)/);
});

test("Save As inlocuieste editorul", () => {
  assert.match(editor, /router\.replace\("\/studio\/create"/);
});

test("iesirea din editoare are fallback fara istoric", () => {
  for (const f of ["app/studio/create.tsx", "app/model-studio/[id].tsx"]) {
    assert.match(readFileSync(f, "utf8"), /function exitEditor\(\) \{\s+if \(router\.canGoBack\(\)\)/);
  }
});
