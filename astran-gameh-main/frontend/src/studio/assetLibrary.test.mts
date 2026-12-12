// node --experimental-strip-types --test src/studio/assetLibrary.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { exportModelFile, parseModelFile, renameParts, matchesQuery, MAX_IMPORT_PARTS, MODEL_FILE_VERSION } from "./assetLibrary.ts";

const root = { id: "root", name: "Car", type: "group", parent: null, x: 0, y: 0, z: 0 };
const body = { id: "p1", name: "Body", type: "cube", parent: "root", color: "#ff0000" };
const model = { name: "Car", parts: [root, body] };
const fileOf = (o: any) => JSON.stringify({ format: "astran-model", version: 1, ...o });

test("export -> import: round-trip identic", () => {
  const r = parseModelFile(exportModelFile(model));
  assert.ok(r.ok);
  if (r.ok) { assert.equal(r.name, "Car"); assert.deepEqual(r.parts, model.parts); }
});

test("respinge: gol, non-JSON, alt format, versiune noua, fara piese, prea mare", () => {
  const bad = (t: string, re: RegExp) => { const r = parseModelFile(t); assert.equal(r.ok, false, t.slice(0, 40)); assert.match((r as any).error, re); };
  bad("   ", /nimic/);
  bad("{nope", /JSON/);
  bad(JSON.stringify({ parts: [root] }), /format/);
  bad(JSON.stringify([1, 2]), /format/);
  bad(fileOf({ version: MODEL_FILE_VERSION + 1, parts: [root] }), /mai nouă/);
  bad(fileOf({ version: 0, parts: [root] }), /Versiune/);
  bad(fileOf({ parts: [] }), /nu are piese/);
  bad(fileOf({ parts: "x" }), /nu are piese/);
  bad("x".repeat(2_000_001), /prea mare/);
  bad(fileOf({ parts: Array.from({ length: MAX_IMPORT_PARTS + 1 }, (_, i) => ({ id: "p" + i, type: "cube", parent: "root" })) }), /Prea multe/);
});

test("respinge piese invalide: tip necunoscut, id duplicat, fara/dubla radacina, parinte inexistent, radacina nu e grup", () => {
  const bad = (parts: any[], re: RegExp) => { const r = parseModelFile(fileOf({ parts })); assert.equal(r.ok, false); assert.match((r as any).error, re); };
  bad([root, { ...body, type: "script" }], /necunoscut/);
  bad([root, body, { ...body }], /duplicat/);
  bad([body], /rădăcină/);
  bad([root, { ...body, parent: "ghost" }], /părinte/);
  bad([{ ...root, type: "cube" }], /grup/);
  bad([{ ...root, parent: "x" }, body], /grup/);
  bad([root, 5], /obiect/);
  bad([root, { ...body, id: "" }], /id invalid/);
  bad([root, { ...body, id: "a".repeat(65) }], /id invalid/);
});

test("din fisier se trimit DOAR piesele: model_id/owner din fisier nu trec; numele vine din radacina", () => {
  const r = parseModelFile(fileOf({ model_id: "model_victim", owner_id: "someone", name: "ignored", parts: [{ ...root, name: "  Mine  " }, body] }));
  assert.ok(r.ok);
  if (r.ok) { assert.equal(r.name, "Mine"); assert.deepEqual(Object.keys(r), ["ok", "name", "parts"]); }
  const long = parseModelFile(fileOf({ parts: [{ ...root, name: "x".repeat(200) }] }));
  assert.ok(long.ok && long.name.length === 48);
});

test("renameParts schimba doar radacina; nume gol => null; nu muta originalul", () => {
  const parts = [root, body];
  const out = renameParts(parts, "  Truck ")!;
  assert.equal(out[0].name, "Truck"); assert.equal(out[1].name, "Body"); assert.equal(parts[0].name, "Car");
  assert.equal(renameParts(parts, "   "), null);
  assert.equal(renameParts(parts, "y".repeat(100))![0].name!.toString().length, 48);
});

test("matchesQuery: fara diferenta de majuscule, gol = toate", () => {
  assert.ok(matchesQuery("Red Sports Car", "sports"));
  assert.ok(matchesQuery("x", "  "));
  assert.equal(matchesQuery("Tree", "car"), false);
});
