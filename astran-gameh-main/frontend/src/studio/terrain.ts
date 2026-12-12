// frontend/src/studio/terrain.ts
// Terrain-ul scenei: harta de inaltimi (heightmap) + materialul pictat pe fiecare varf + nivelul apei.
// Modul PUR (fara three.js / React): il folosesc la fel Studio (pensule), Play (inaltimea solului pentru jucator)
// si testele. Reteaua e (res+1) x (res+1) varfuri, centrata in origine, pe latura `size` metri;
// varful (i, j) e la x = -size/2 + i*cell, z = -size/2 + j*cell, la indexul j*(res+1)+i.
export const TERRAIN_MATERIALS = ["grass", "sand", "rock", "snow", "dirt"] as const;
export type TerrainMaterial = (typeof TERRAIN_MATERIALS)[number];
export const TERRAIN_COLORS: Record<TerrainMaterial, string> = {
  grass: "#4c9a3c", sand: "#d8c27a", rock: "#7d7f86", snow: "#f1f5f9", dirt: "#7a5638",
};

export const TERRAIN_MIN_RES = 4;
export const TERRAIN_MAX_RES = 64;        // ca backend/astran_sandbox/scene_validation.TERRAIN_MAX_RES
export const TERRAIN_MIN_SIZE = 16;
export const TERRAIN_MAX_SIZE = 400;
export const TERRAIN_H_MIN = -20;
export const TERRAIN_H_MAX = 60;

export type SceneTerrain = {
  res: number;
  size: number;
  heights: number[];   // (res+1)^2 valori, in metri
  paint: number[];     // (res+1)^2 indici in TERRAIN_MATERIALS
  water?: number;      // nivelul apei (y); lipsa = fara apa
};

export type TerrainKind = "flat" | "hills" | "mountains" | "valleys";
export type BrushTool = "raise" | "lower" | "smooth" | "flatten" | "paint" | "erase";

export const vertexCount = (res: number) => (res + 1) * (res + 1);
const clampH = (h: number) => Math.min(TERRAIN_H_MAX, Math.max(TERRAIN_H_MIN, h));

// ---------- zgomot determinist (acelasi seed => acelasi teren) ----------
function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const smooth = (t: number) => t * t * (3 - 2 * t);
function valueNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = smooth(x - x0), fz = smooth(z - z0);
  const a = hash2(x0, z0, seed), b = hash2(x0 + 1, z0, seed), c = hash2(x0, z0 + 1, seed), d = hash2(x0 + 1, z0 + 1, seed);
  const top = a + (b - a) * fx, bot = c + (d - c) * fx;
  return top + (bot - top) * fz;
}
function fbm(x: number, z: number, seed: number): number {
  let amp = 1, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < 4; i++) { sum += valueNoise(x * f, z * f, seed + i * 101) * amp; norm += amp; amp *= 0.5; f *= 2; }
  return sum / norm;
}

function paintFor(h: number): number {
  if (h > 14) return 3; // snow
  if (h > 8) return 2;  // rock
  if (h < -3) return 4; // dirt
  return 0;             // grass
}

export function createTerrain(opts: { res?: number; size?: number; kind?: TerrainKind; seed?: number } = {}): SceneTerrain {
  const res = Math.min(TERRAIN_MAX_RES, Math.max(TERRAIN_MIN_RES, Math.round(opts.res ?? 48)));
  const size = Math.min(TERRAIN_MAX_SIZE, Math.max(TERRAIN_MIN_SIZE, opts.size ?? 80));
  const kind = opts.kind ?? "flat";
  const seed = opts.seed ?? 1;
  const n = vertexCount(res);
  const heights = new Array<number>(n).fill(0);
  const paint = new Array<number>(n).fill(0);
  if (kind !== "flat") {
    const cell = size / res;
    for (let j = 0; j <= res; j++) {
      for (let i = 0; i <= res; i++) {
        const wx = -size / 2 + i * cell, wz = -size / 2 + j * cell;
        let h = 0;
        if (kind === "hills") h = (fbm(wx * 0.05, wz * 0.05, seed) - 0.5) * 2 * 3.5;
        else if (kind === "mountains") { const r = 1 - Math.abs(2 * fbm(wx * 0.035, wz * 0.035, seed) - 1); h = Math.pow(r, 2.2) * 22 - 2; }
        else h = (fbm(wx * 0.05, wz * 0.05, seed) - 0.65) * 14; // valleys
        h = Math.round(clampH(h) * 100) / 100;
        heights[j * (res + 1) + i] = h;
        paint[j * (res + 1) + i] = paintFor(h);
      }
    }
  }
  return { res, size, heights, paint };
}

export function cloneTerrain(t: SceneTerrain): SceneTerrain {
  return { ...t, heights: t.heights.slice(), paint: t.paint.slice() };
}

export function roundTerrain(t: SceneTerrain): SceneTerrain {
  return { ...t, heights: t.heights.map(h => Math.round(h * 100) / 100) };
}

export function isValidTerrain(t: unknown): t is SceneTerrain {
  const x = t as SceneTerrain;
  return !!x && Number.isInteger(x.res) && x.res >= TERRAIN_MIN_RES && x.res <= TERRAIN_MAX_RES
    && typeof x.size === "number" && x.size >= TERRAIN_MIN_SIZE && x.size <= TERRAIN_MAX_SIZE
    && Array.isArray(x.heights) && x.heights.length === vertexCount(x.res)
    && Array.isArray(x.paint) && x.paint.length === vertexCount(x.res);
}

// Inaltimea terenului in (x, z), interpolare bilineara. In afara terenului = 0 (nivelul baseplate-ului).
export function heightAt(t: SceneTerrain, x: number, z: number): number {
  const half = t.size / 2;
  if (x < -half || x > half || z < -half || z > half) return 0;
  const cell = t.size / t.res;
  const fx = (x + half) / cell, fz = (z + half) / cell;
  const i0 = Math.min(t.res - 1, Math.floor(fx)), j0 = Math.min(t.res - 1, Math.floor(fz));
  const tx = fx - i0, tz = fz - j0;
  const w = t.res + 1;
  const h00 = t.heights[j0 * w + i0], h10 = t.heights[j0 * w + i0 + 1];
  const h01 = t.heights[(j0 + 1) * w + i0], h11 = t.heights[(j0 + 1) * w + i0 + 1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

// Aplica o "amprenta" a pensulei IN LOC pe t (apelantul lucreaza pe o copie si face commit la sfarsitul gestului).
// Intoarce true daca s-a schimbat ceva. strength: 0.1..1; radius in metri.
export function applyBrush(
  t: SceneTerrain, tool: BrushTool, cx: number, cz: number, radius: number, strength: number,
  opts: { material?: number; flattenY?: number } = {},
): boolean {
  const r = Math.max(0.5, radius);
  const s = Math.min(1, Math.max(0.05, strength));
  const cell = t.size / t.res, half = t.size / 2, w = t.res + 1;
  const i0 = Math.max(0, Math.floor((cx - r + half) / cell)), i1 = Math.min(t.res, Math.ceil((cx + r + half) / cell));
  const j0 = Math.max(0, Math.floor((cz - r + half) / cell)), j1 = Math.min(t.res, Math.ceil((cz + r + half) / cell));
  const src = tool === "smooth" ? t.heights.slice() : null; // netezirea citeste valorile vechi, nu pe cele deja modificate
  let changed = false;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(-half + i * cell - cx, -half + j * cell - cz);
      if (d >= r) continue;
      const f = smooth(1 - d / r);
      const k = j * w + i;
      const h = t.heights[k];
      let nh = h;
      if (tool === "raise") nh = h + s * 0.1 * f;
      else if (tool === "lower") nh = h - s * 0.1 * f;
      else if (tool === "flatten") nh = h + ((opts.flattenY ?? 0) - h) * f * Math.min(1, s * 1.5);
      else if (tool === "smooth") {
        const a = src!;
        const avg = (a[j * w + Math.max(0, i - 1)] + a[j * w + Math.min(t.res, i + 1)] + a[Math.max(0, j - 1) * w + i] + a[Math.min(t.res, j + 1) * w + i]) / 4;
        nh = h + (avg - h) * f * Math.min(1, s);
      } else if (tool === "erase") {
        nh = h * (1 - f * Math.min(1, s));
        if (Math.abs(nh) < 0.01) nh = 0;
        if (f > 0.5 && t.paint[k] !== 0) { t.paint[k] = 0; changed = true; }
      } else if (tool === "paint") {
        const m = Math.min(TERRAIN_MATERIALS.length - 1, Math.max(0, opts.material ?? 0));
        if (f > 0.3 && t.paint[k] !== m) { t.paint[k] = m; changed = true; }
      }
      nh = clampH(nh);
      if (nh !== h) { t.heights[k] = nh; changed = true; }
    }
  }
  return changed;
}

export function setWater(t: SceneTerrain, level: number | undefined): SceneTerrain {
  if (level === undefined) { const { water: _drop, ...rest } = t; return rest; }
  return { ...t, water: Math.round(Math.min(TERRAIN_H_MAX, Math.max(TERRAIN_H_MIN, level)) * 10) / 10 };
}
