// Verificare statica: pe Android cu edgeToEdgeEnabled, KeyboardAvoidingView fara behavior nu face nimic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

test("niciun KeyboardAvoidingView nu dezactiveaza behavior pe Android", () => {
  for (const dir of ["app", "src"]) {
    for (const f of readdirSync(dir, { recursive: true }) as string[]) {
      if (!f.endsWith(".tsx")) continue;
      assert.doesNotMatch(readFileSync(`${dir}/${f}`, "utf8"), /behavior=\{Platform\.OS === "ios" \? "padding" : undefined\}/, f);
    }
  }
});
