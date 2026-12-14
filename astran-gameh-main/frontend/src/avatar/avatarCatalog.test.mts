import test from "node:test";
import assert from "node:assert/strict";
import { CATEGORIES, DEFAULT_LOOK, resolveItem } from "./avatarCatalog.ts";

test("fiecare categorie are default valid și id-uri unice", () => {
  for (const c of CATEGORIES) {
    const ids = c.items.map(i => i.id);
    assert.equal(new Set(ids).size, ids.length, c.key);
    assert.ok(ids.includes(DEFAULT_LOOK[c.key]), c.key);
    for (const i of ids) assert.match(i, /^[a-z0-9_]{1,24}$/);
    if (c.color) assert.match(DEFAULT_LOOK[c.color], /^#[0-9a-f]{6}$/);
  }
});
test("id necunoscut -> default", () => assert.equal(resolveItem({ hat: "xx" }, "hat").id, "none"));
