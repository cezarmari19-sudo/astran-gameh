// node --experimental-strip-types --test src/studio/sceneProps.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { objectOpacity, materialParams, parseAttrValue, setAttribute, removeAttribute, clamp01, MAX_ATTRIBUTES } from "./sceneProps.ts";

test("opacitate: obiect vechi = 1 (neschimbat), spawn = 0.55, sticla 0.4, transparenta se aplica peste", () => {
  assert.equal(objectOpacity({ type: "cube" }), 1);
  assert.equal(objectOpacity({ type: "spawn", transparency: 0.9 }), 0.55);
  assert.equal(objectOpacity({ type: "cube", material: "glass" }), 0.4);
  assert.equal(objectOpacity({ type: "cube", transparency: 0.25 }), 0.75);
  assert.equal(objectOpacity({ type: "cube", transparency: 5 }), 0);
  assert.equal(objectOpacity({ type: "cube", transparency: NaN as any }), 1);
  assert.ok(Math.abs(objectOpacity({ type: "cube", material: "glass", transparency: 0.5 }) - 0.2) < 1e-9);
  assert.equal(clamp01("x"), 0);
});

test("material lipsa pastreaza aspectul vechi; neon e emisiv; necunoscut cade pe default", () => {
  assert.deepEqual(materialParams(undefined), { roughness: 0.5, metalness: 0.1, emissive: false });
  assert.deepEqual(materialParams("lava"), materialParams(undefined));
  assert.equal(materialParams("neon").emissive, true);
  assert.equal(materialParams("metal").metalness, 0.9);
});

test("parseAttrValue: bool, numar, text", () => {
  assert.equal(parseAttrValue("true"), true);
  assert.equal(parseAttrValue(" false "), false);
  assert.equal(parseAttrValue("12.5"), 12.5);
  assert.equal(parseAttrValue("-3"), -3);
  assert.equal(parseAttrValue(""), "");
  assert.equal(parseAttrValue("abc"), "abc");
  assert.equal(parseAttrValue("Infinity"), "Infinity");   // nu e numar finit => ramane text
  assert.equal((parseAttrValue("x".repeat(500)) as string).length, 128);
});

test("setAttribute valideaza numele si limita; removeAttribute goleste campul", () => {
  const bad = setAttribute(undefined, "1abc", "1");
  assert.equal(bad.ok, false);
  assert.equal(setAttribute(undefined, "bad key", "1").ok, false);
  const r = setAttribute(undefined, "hp", "50");
  assert.ok(r.ok && r.attrs.hp === 50);
  const r2 = setAttribute((r as any).attrs, "hp", "60");           // suprascriere, nu atribut nou
  assert.ok(r2.ok && r2.attrs.hp === 60);
  let full: any = {};
  for (let i = 0; i < MAX_ATTRIBUTES; i++) full[`k${i}`] = i;
  assert.equal(setAttribute(full, "extra", "1").ok, false);
  assert.equal(setAttribute(full, "k3", "9").ok, true);            // existent: permis chiar la limita
  assert.equal(removeAttribute({ a: 1 }, "a"), undefined);
  assert.deepEqual(removeAttribute({ a: 1, b: 2 }, "a"), { b: 2 });
});
