import test from "node:test";
import assert from "node:assert/strict";
import { metaFromGame, metaForDraft, metaKey } from "./gameMeta.ts";

const g = { title: "Joc", age_category: "under_18", is_public: true, max_players: 8 };
test("o schimbare de descriere se vede", () => {
  const a = metaFromGame(g);
  assert.notEqual(metaKey(a), metaKey({ ...a, description: "nou" }));
  assert.equal(metaKey(a), metaKey(metaFromGame({ ...g })));
});
test("miniatura uriasa nu intra in ciorna", () => {
  const m = { ...metaFromGame(g), thumbnail: "x".repeat(600_000) };
  assert.equal("thumbnail" in metaForDraft(m), false);
  assert.equal(metaForDraft(m).title, "Joc");
});
