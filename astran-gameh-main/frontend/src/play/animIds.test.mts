// Teste pentru animIds.ts. Rulare (Node >= 22.6, fara dependente):
//   node --experimental-strip-types --test src/play/animIds.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { ANIM_IDS, isAnimId, normalizeAnim } from "./animIds.ts";

test("allowlist-ul clientului e exact cel de pe server", () => {
  assert.deepEqual([...ANIM_IDS], ["idle", "walk", "run", "jump", "fall", "land"]);
});

test("ID-urile valide trec", () => {
  for (const id of ANIM_IDS) { assert.equal(isAnimId(id), true); assert.equal(normalizeAnim(id), id); }
});

test("orice altceva e respins, fara normalizare", () => {
  const bad: unknown[] = ["dance", "Jump", "JUMP", " jump", "jump ", "jump\n", "", "constructor", "__proto__", "toString",
    "hasOwnProperty", "valueOf", "prototype", "<script>alert(1)</script>", "x".repeat(10000),
    1, 0, 1.5, true, false, null, undefined, [], ["jump"], {}, { a: "jump" }, () => "jump", Symbol("jump")];
  for (const v of bad) {
    assert.equal(isAnimId(v), false, String(typeof v));
    assert.equal(normalizeAnim(v), "idle");
  }
  assert.equal(normalizeAnim("nope", "walk"), "walk");
});
