// Regresie: navigare catre ecrane inexistente si importuri cu nume care nu exista in modulele locale.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const walk = (d: string): string[] => readdirSync(join(root, d), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
const sources = [...walk("app"), ...walk("src")].filter((f) => /\.tsx?$/.test(f));

test("fiecare destinatie router.push/replace are un ecran", () => {
  const routes = walk("app").filter((f) => f.endsWith(".tsx") && !f.endsWith("_layout.tsx")).map((f) =>
    "/" + f.slice(4, -4).replace(/\([^)]*\)\//g, "").replace(/(^|\/)index$/, ""));
  const patterns = routes.map((r) => new RegExp("^" + r.replace(/\[[^\]]*\]/g, "[^/]+") + "$"));
  const bad: string[] = [];
  for (const f of sources) {
    for (const m of readFileSync(join(root, f), "utf8").matchAll(/router\.(?:push|replace|navigate)\(\s*(?:\{\s*pathname:\s*)?([`"'])(\/[^`"']*)\1/g)) {
      const url = m[2].replace(/\$\{[^}]*\}/g, "x").split("?")[0].replace(/\/\([^)]*\)/g, "") || "/";
      if (!routes.includes(url) && !patterns.some((p) => p.test(url))) bad.push(`${f}: ${m[2]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("importurile cu nume din module locale exista", () => {
  const bad: string[] = [];
  for (const f of sources) {
    for (const m of readFileSync(join(root, f), "utf8").matchAll(/^import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"(@\/[^"]+|\.[^"]+)"/gm)) {
      const base = m[2].startsWith("@/") ? join(root, m[2].slice(2)) : join(root, dirname(f), m[2]);
      const file = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((p) => /\.[mc]?tsx?$/.test(p) && existsSync(p));
      if (!file) continue;
      const target = readFileSync(file, "utf8");
      for (const raw of m[1].replace(/\/\/.*$/gm, "").split(",")) {
        const name = raw.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0];
        if (!name) continue;
        const exported = new RegExp(`export\\s+(?:declare\\s+)?(?:async\\s+)?(?:default\\s+)?(?:function\\*?|const|let|class|type|interface|enum)\\s+${name}\\b|export\\s+(?:type\\s+)?\\{[^}]*\\b${name}\\b`);
        if (!exported.test(target) && !/export\s+\*\s+from/.test(target)) bad.push(`${f}: ${name} <- ${m[2]}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
