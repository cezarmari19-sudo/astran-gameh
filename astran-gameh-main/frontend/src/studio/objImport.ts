// Import OBJ -> model Astran (o piesa "mesh"). Modul PUR (testat in objImport.test.mts).
// Se citeste doar geometria (v / f). Materialele, texturile si UV-urile nu sunt suportate de formatul de mesh.
import type { ModelFileResult } from "./assetLibrary";

export const OBJ_LIMITS = { maxChars: 2_000_000, maxVerts: 6000, maxFaces: 6000, maxFaceVerts: 64 }; // ca studio_routes.py
export const looksLikeObj = (text: string) => /^\s*v\s+\S+\s+\S+\s+\S+/m.test(text) && !text.trim().startsWith("{");

const round = (v: number) => Math.round(v * 10000) / 10000;

export function parseObj(text: string, name = "OBJ model"): ModelFileResult {
  if (text.length > OBJ_LIMITS.maxChars) return { ok: false, error: "Fișierul e prea mare (max ~2 MB)." };
  const verts: number[][] = [];
  const faces: number[][] = [];
  for (const line of text.split("\n")) {
    const [tag, ...args] = line.trim().split(/\s+/);
    if (tag === "v") {
      const p = args.slice(0, 3).map(Number);
      if (p.length < 3 || p.some(n => !Number.isFinite(n))) return { ok: false, error: "Vertex invalid în fișierul OBJ." };
      verts.push(p);
    } else if (tag === "f") {
      const idx: number[] = [];
      for (const a of args) {
        const n = parseInt(a.split("/")[0], 10);
        const i = n < 0 ? verts.length + n : n - 1;
        if (!Number.isInteger(i) || i < 0 || i >= verts.length) return { ok: false, error: "O față folosește un vertex inexistent." };
        if (!idx.includes(i)) idx.push(i);
      }
      if (idx.length < 3) continue;
      if (idx.length <= OBJ_LIMITS.maxFaceVerts) faces.push(idx);
      else for (let k = 1; k + 1 < idx.length; k++) faces.push([idx[0], idx[k], idx[k + 1]]);
      if (faces.length > OBJ_LIMITS.maxFaces) return { ok: false, error: `Prea multe fețe (max ${OBJ_LIMITS.maxFaces}). Simplifică modelul.` };
    }
  }
  if (!faces.length) return { ok: false, error: "Fișierul OBJ nu are fețe." };

  // pastram doar vertexurile folosite
  const remap = new Map<number, number>();
  const used: number[][] = [];
  const f = faces.map(face => face.map(i => {
    let j = remap.get(i);
    if (j === undefined) { j = used.length; remap.set(i, j); used.push(verts[i]); }
    return j;
  }));
  if (used.length > OBJ_LIMITS.maxVerts) return { ok: false, error: `Prea multe vertexuri (max ${OBJ_LIMITS.maxVerts}). Simplifică modelul.` };

  const min = [0, 1, 2].map(k => used.reduce((m, p) => Math.min(m, p[k]), Infinity));
  const max = [0, 1, 2].map(k => used.reduce((m, p) => Math.max(m, p[k]), -Infinity));
  const size = Math.max(...max.map((v, k) => v - min[k]));
  if (!(size > 0)) return { ok: false, error: "Modelul are dimensiune zero." };
  // unitati nepotrivite (mm, cm...): aducem cea mai mare latura la 4; altfel pastram marimea
  const s = size > 10 || size < 0.5 ? 4 / size : 1;
  const v = used.flatMap(p => p.map((c, k) => round((c - (min[k] + max[k]) / 2) * s)));
  const label = name.trim().slice(0, 48) || "OBJ model";
  const common = { x: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1, color: "#a3a3a3", material: "matte", opacity: 1, visible: true };
  return { ok: true, name: label, parts: [
    { ...common, id: "root", type: "group", parent: null, name: label, y: 0 },
    { ...common, id: "m1", type: "mesh", parent: "root", name: label, y: round(((max[1] - min[1]) * s) / 2), mesh: { v, f } },
  ] };
}
