// Verificare statica: un ecran care n-a putut incarca datele nu are voie sa le suprascrie la Save.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

for (const [file, flag] of [["app/studio/create.tsx", "gameLoadFailed"], ["app/model-studio/[id].tsx", "loadFailed"]]) {
  test(`${file}: save() se opreste daca incarcarea a esuat`, () => {
    const src = readFileSync(file, "utf8");
    assert.match(src, new RegExp(`${flag}\\.current = true`));
    const body = src.slice(src.indexOf("async function save("));
    assert.ok(body.indexOf(`${flag}.current`) < body.indexOf("await api("));
  });
}
