// node --experimental-strip-types --test src/studio/script.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { LUAU_API, LUAU_GLOBALS, LUAU_MEMBERS, INSTANCE_PROPS, INSTANCE_METHODS } from "./luauApi.ts";
import { LUAU_COMPLETE_JS } from "./luauComplete.ts";
import { resolveScriptPath, parseErrorLocation, toOutputLines, diagnosticsFrom, filterLines, countByKind } from "./scriptDiagnostics.ts";

const luauComplete = new Function(LUAU_COMPLETE_JS + "; return luauComplete;")() as (b: string, e: boolean, w: string[], a: any) => any;
const labels = (r: any) => r.options.map((o: any) => o.label);

// ---------- completeness fata de prelude ----------
const prelude = fs.readFileSync(new URL("../../../backend/astran_sandbox/prelude.luau", import.meta.url), "utf8");
const preludeFns = (p: string) => [...prelude.matchAll(new RegExp(`^function ${p}[.:]([A-Za-z_0-9]+)`, "gm"))].map(m => m[1]);

test("API-ul din prelude e complet in lista de autocomplete (lista nu ramane in urma)", () => {
  const checks: [string, string[]][] = [
    ["V3", LUAU_MEMBERS.Vector3.map(i => i.label)], ["C3", LUAU_MEMBERS.Color3.map(i => i.label)],
    ["InstanceLib", LUAU_MEMBERS.Instance.map(i => i.label)], ["MaterialLib", LUAU_MEMBERS.Material.map(i => i.label)],
    ["AssetsLib", LUAU_MEMBERS.Assets.map(i => i.label)], ["taskLib", LUAU_MEMBERS.task.map(i => i.label)],
    ["PartMethods", INSTANCE_METHODS.map(i => i.label)], ["WorkspaceMethods", LUAU_MEMBERS.workspace.map(i => i.label)],
    ["GameMethods", LUAU_MEMBERS.game.map(i => i.label)],
  ];
  for (const [p, have] of checks) {
    const names = preludeFns(p);
    assert.ok(names.length > 0, `prelude nu mai are ${p}?`);
    for (const n of names) assert.ok(have.includes(n), `${p}.${n} e in prelude dar lipseste din luauApi.ts`);
  }
  // proprietatile pieselor (__index / __newindex)
  const i = prelude.indexOf("PartMT.__index = function"), j = prelude.indexOf("PartMT.__tostring");
  for (const k of new Set([...prelude.slice(i, j).matchAll(/key == "([A-Za-z_0-9]+)"/g)].map(m => m[1])))
    assert.ok(INSTANCE_PROPS.some(p => p.label === k), `proprietatea Part.${k} lipseste din luauApi.ts`);
  // globalele atribuite in prelude
  for (const g of ["workspace", "game", "task", "Instance", "Vector3", "Color3", "Material", "Assets"])
    assert.ok(LUAU_GLOBALS.some(x => x.label === g), `global lipsa: ${g}`);
});

// ---------- autocomplete ----------
test("autocomplete: membri dupa 'Vector3.', 'task.', receptor necunoscut, metode dupa ':'", () => {
  assert.deepEqual(labels(luauComplete("local v = Vector3.", false, [], LUAU_API)), ["new", "Dot", "Lerp"]);
  const r = luauComplete("task.wa", false, [], LUAU_API);
  assert.equal(r.from, "task.".length);                              // inlocuieste doar "wa"
  assert.ok(labels(r).includes("wait"));
  assert.ok(labels(luauComplete("part.", false, [], LUAU_API)).includes("Position"));
  const m = luauComplete("part:", false, [], LUAU_API);
  assert.ok(labels(m).includes("GetAttribute") && !labels(m).includes("Position"));
});

test("autocomplete: cuvinte din document + globale; nu se completeaza in comentarii/siruri sau sub 2 litere", () => {
  const r = luauComplete("local x = work", false, ["worker", "work", "other"], LUAU_API);
  assert.equal(r.from, "local x = ".length);
  assert.ok(labels(r).includes("workspace") && labels(r).includes("worker") && !labels(r).includes("work"));
  assert.equal(luauComplete("x = w", false, [], LUAU_API), null);
  assert.ok(luauComplete("x = w", true, [], LUAU_API));              // Ctrl+Space
  assert.equal(luauComplete("local a = 1 -- wor", false, [], LUAU_API), null);
  assert.equal(luauComplete('print("hel', false, [], LUAU_API), null);
  assert.ok(luauComplete('print("a") ; wor', false, [], LUAU_API), "dupa un sir inchis completam din nou");
});

// ---------- erori / output ----------
const PATHS = ["main.lua", "lib/util.lua", "ui/hud.luau", "README.md"];

test("parseErrorLocation: formatele REALE din sandbox + tag-uri [server]/[client]", () => {
  assert.deepEqual(parseErrorLocation("main:3: attempt to index nil with 'x'", PATHS), { path: "main.lua", line: 3, message: "attempt to index nil with 'x'" });
  assert.deepEqual(parseErrorLocation("[server] main:2: Expected ')' (to close '(' at column 6), got <eof>", PATHS)?.line, 2);
  assert.equal(parseErrorLocation("lib/util:12: deep", PATHS)?.path, "lib/util.lua");
  assert.equal(parseErrorLocation("ui/hud:4: x", PATHS)?.path, "ui/hud.luau");
  assert.equal(parseErrorLocation('[string "main"]:7: bad', PATHS)?.line, 7);
  assert.equal(parseErrorLocation("main:5:9: with column", PATHS)?.message, "with column");
  assert.equal(parseErrorLocation("Script timed out after 5s", PATHS), null);
  assert.equal(parseErrorLocation("ghost:3: x", PATHS), null, "fisier necunoscut");
  assert.equal(parseErrorLocation("main:0: x", PATHS), null);
  assert.equal(resolveScriptPath("main", PATHS), "main.lua");
});

test("toOutputLines: warn separat de eroare, erorile primesc fisier+linie; diagnostice + filtre + contoare", () => {
  const lines = toOutputLines({
    output: [{ level: "print", msg: "a" }, { level: "warn", msg: "careful" }],
    errors: ["main:3: attempt to index nil with 'x'", "Script timed out"],
    truncated: true,
  }, "[client] ", PATHS);
  assert.deepEqual(lines.map(l => l.kind), ["log", "warn", "error", "error", "log"]);
  assert.equal(lines[1].text, "[client] careful");
  assert.deepEqual([lines[2].path, lines[2].line, lines[3].path], ["main.lua", 3, undefined]);
  assert.deepEqual(diagnosticsFrom(lines), { "main.lua": [{ line: 3, message: "attempt to index nil with 'x'", severity: "error" }] });
  assert.deepEqual(countByKind(lines), { log: 2, warn: 1, error: 2 });
  assert.deepEqual(filterLines(lines, "warn").map(l => l.text), ["[client] careful"]);
  assert.equal(filterLines(lines, "all").length, 5);
  assert.deepEqual(toOutputLines(undefined, "", PATHS), []);
});
