import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RIBBON_TABS, RIBBON_TOOLS, inRibbon } from "./ribbon.ts";

test("fiecare unealta folosita in editor are o sectiune si invers", () => {
  const src = readFileSync(new URL("../../app/studio/create.tsx", import.meta.url), "utf8");
  const used = new Set([...src.matchAll(/inRibbon\(ribbon, "(\w+)"\)/g)].map(m => m[1]));
  const listed = new Set(RIBBON_TABS.flatMap(t => RIBBON_TOOLS[t]));
  assert.deepEqual([...used].sort(), [...listed].sort());
  assert.ok(inRibbon("Model", "add") && !inRibbon("Home", "add"));
});
