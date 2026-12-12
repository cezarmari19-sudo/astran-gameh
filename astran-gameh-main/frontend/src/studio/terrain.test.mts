// node --experimental-strip-types --test src/studio/terrain.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createTerrain, applyBrush, heightAt, cloneTerrain, isValidTerrain, setWater, roundTerrain, vertexCount, TERRAIN_H_MAX, TERRAIN_H_MIN } from "./terrain.ts";
import { patchLighting, resolveLighting, sunPosition, DEFAULT_SUN_POS } from "./lighting.ts";

const idx = (t: any, x: number, z: number) => Math.round((z + t.size / 2) / (t.size / t.res)) * (t.res + 1) + Math.round((x + t.size / 2) / (t.size / t.res));

test("createTerrain: plat, dimensiuni corecte, clamp la limite", () => {
  const t = createTerrain({ res: 16, size: 32 });
  assert.equal(t.heights.length, vertexCount(16));
  assert.ok(t.heights.every(h => h === 0) && t.paint.every(p => p === 0));
  assert.ok(isValidTerrain(t));
  assert.equal(createTerrain({ res: 9999, size: 99999 }).res, 64);
  assert.equal(createTerrain({ res: 1, size: 1 }).size, 16);
});

test("generatoare: deterministe dupa seed, diferite intre tipuri, in limite, cu materiale pictate", () => {
  const a = createTerrain({ kind: "mountains", seed: 7 }), b = createTerrain({ kind: "mountains", seed: 7 }), c = createTerrain({ kind: "mountains", seed: 8 });
  assert.deepEqual(a.heights, b.heights);
  assert.notDeepEqual(a.heights, c.heights);
  const hills = createTerrain({ kind: "hills" }), val = createTerrain({ kind: "valleys" });
  assert.ok(Math.max(...hills.heights) <= 3.5 && Math.min(...hills.heights) >= -3.5);
  assert.ok(Math.min(...val.heights) < 0, "vaile coboara sub 0");
  assert.ok(Math.max(...a.heights) > 8, "muntii urca");
  for (const t of [a, hills, val]) assert.ok(t.heights.every(h => h >= TERRAIN_H_MIN && h <= TERRAIN_H_MAX));
  assert.ok(a.paint.some(p => p === 2 || p === 3), "munti: stanca/zapada");
});

test("heightAt: bilinear, exact in varfuri, 0 in afara", () => {
  const t = createTerrain({ res: 4, size: 16 });                 // cell = 4
  t.heights[idx(t, 0, 0)] = 8;                                   // varful din centru
  assert.equal(heightAt(t, 0, 0), 8);
  assert.equal(heightAt(t, 2, 0), 4);                            // la jumatate catre un varf de 0
  assert.equal(heightAt(t, 4, 0), 0);
  assert.equal(heightAt(t, 100, 0), 0);
  assert.equal(heightAt(t, -8, -8), 0);                          // colt
});

test("pensule: raise/lower doar in raza, cu clamp; flatten, smooth, paint, erase", () => {
  const t = createTerrain({ res: 32, size: 32 });                // cell = 1
  assert.equal(applyBrush(t, "raise", 0, 0, 4, 1), true);
  assert.ok(t.heights[idx(t, 0, 0)] > 0);
  assert.equal(t.heights[idx(t, 10, 10)], 0, "in afara razei nu se schimba");
  for (let n = 0; n < 2000; n++) applyBrush(t, "raise", 0, 0, 4, 1);
  assert.equal(t.heights[idx(t, 0, 0)], TERRAIN_H_MAX);          // clamp sus
  for (let n = 0; n < 2000; n++) applyBrush(t, "lower", 0, 0, 4, 1);
  assert.equal(t.heights[idx(t, 0, 0)], TERRAIN_H_MIN);          // clamp jos

  const f = createTerrain({ res: 32, size: 32 }); f.heights[idx(f, 0, 0)] = 10;
  const before = f.heights[idx(f, 0, 0)];
  applyBrush(f, "smooth", 0, 0, 3, 1);
  assert.ok(f.heights[idx(f, 0, 0)] < before, "smooth scade un varf izolat");

  const g = createTerrain({ res: 32, size: 32, kind: "hills" });
  for (let n = 0; n < 40; n++) applyBrush(g, "flatten", 0, 0, 5, 1, { flattenY: 2 });
  assert.ok(Math.abs(g.heights[idx(g, 0, 0)] - 2) < 0.05, "flatten converge la inaltimea tinta");

  const p = createTerrain({ res: 32, size: 32 });
  assert.equal(applyBrush(p, "paint", 0, 0, 3, 1, { material: 3 }), true);
  assert.equal(p.paint[idx(p, 0, 0)], 3);
  assert.equal(p.paint[idx(p, 12, 12)], 0);
  applyBrush(p, "erase", 0, 0, 3, 1);
  assert.equal(p.paint[idx(p, 0, 0)], 0);
  assert.equal(applyBrush(p, "paint", 0, 0, 3, 1, { material: 0 }), false, "nimic de schimbat => false");
});

test("clone/round/water nu muta originalul", () => {
  const t = createTerrain({ res: 8, size: 16 });
  const c = cloneTerrain(t); applyBrush(c, "raise", 0, 0, 4, 1);
  assert.ok(t.heights.every(h => h === 0), "originalul ramane neschimbat");
  c.heights[0] = 1.23456; assert.equal(roundTerrain(c).heights[0], 1.23);
  assert.equal(setWater(t, 2.26).water, 2.3);
  assert.equal("water" in setWater(setWater(t, 2), undefined), false);
  assert.equal(isValidTerrain({ ...t, heights: [1, 2] }), false);
});

test("lighting: implicit = aspectul vechi; unghiuri -> pozitie; patch curata valorile", () => {
  assert.deepEqual(sunPosition(undefined), DEFAULT_SUN_POS);
  const r = resolveLighting(undefined, "#112233");
  assert.equal(r.ambient, 0.55); assert.equal(r.sun, 1.1); assert.equal(r.fog, null);
  const up = sunPosition({ sunAzimuth: 0, sunElevation: 90 });
  assert.ok(Math.abs(up[0]) < 1e-6 && up[1] > 11);
  assert.ok(Math.abs(Math.hypot(...sunPosition({ sunAzimuth: 123, sunElevation: 40 })) - 11.87) < 1e-6);
  const p = patchLighting(undefined, { ambient: 9, sun: -1, sunColor: "#ABCDEF", ambientColor: "red" as any, fog: true, fogNear: 50, fogFar: 10 });
  assert.deepEqual(p, { ambient: 2, sun: 0, sunColor: "#abcdef", fog: true, fogNear: 50, fogFar: 51 });
  assert.equal(patchLighting({ ambient: 1 }, { ambient: undefined }), undefined);
  assert.equal(resolveLighting({ fog: true }, "#0F1012").fog!.color, "#0F1012");
});
