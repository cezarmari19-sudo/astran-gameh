// Insereaza un model propriu in scena ca obiecte editabile (fara Shop). Modul PUR (testat in insertModel.test.mts).
// Merg doar formele pe care scena le stie (cube, sphere, cylinder, cone, plane). Mesh/torus au nevoie de geometrie
// salvata, deci raman pe calea Shop -> "Attach".
import type { SceneObj } from "./sceneShared";
import type { SceneMaterial } from "./sceneProps";

export type ModelPart = {
  id: string; name?: string; type: string; parent: string | null;
  x: number; y: number; z: number; rx: number; ry: number; rz: number; sx: number; sy: number; sz: number;
  color: string; material?: string; opacity?: number; visible?: boolean;
};
export type InsertResult = { ok: true; objects: SceneObj[] } | { ok: false; error: string };

type V = [number, number, number];
type M = number[][];
const D = Math.PI / 180;
const round = (v: number) => Math.round(v * 1000) / 1000 || 0;

function rotation(rx: number, ry: number, rz: number): M { // XYZ, ca in three.js
  const [a, b, c] = [rx * D, ry * D, rz * D];
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  return [
    [cb * cc, -cb * sc, sb],
    [ca * sc + sa * cc * sb, ca * cc - sa * sb * sc, -sa * cb],
    [sa * sc - ca * cc * sb, sa * cc + ca * sb * sc, ca * cb],
  ];
}
function euler(m: M): V {
  const ry = Math.asin(Math.max(-1, Math.min(1, m[0][2])));
  const free = Math.abs(m[0][2]) < 0.9999999;
  const rx = free ? Math.atan2(-m[1][2], m[2][2]) : Math.atan2(m[2][1], m[1][1]);
  const rz = free ? Math.atan2(-m[0][1], m[0][0]) : 0;
  return [round(rx / D), round(ry / D), round(rz / D)];
}
const apply = (m: M, v: V): V => m.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as V;
const mul = (a: M, b: M): M => a.map(r => [0, 1, 2].map(j => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));

// cat trebuie micsorata forma din scena ca sa fie cat cea din Model Studio (vezi geometryFor / geometryForShape)
const FIT: Record<string, V> = {
  cube: [1, 1, 1], plane: [1, 1, 1], sphere: [1 / 1.2, 1 / 1.2, 1 / 1.2], cylinder: [1, 1 / 1.2, 1], cone: [1 / 1.2, 1 / 1.2, 1 / 1.2],
};

export function modelToObjects(parts: ModelPart[], at: { x: number; z: number }, folderId: string, newId: () => string): InsertResult {
  const by = new Map(parts.map(p => [p.id, p]));
  const found: { p: ModelPart; pos: V; rot: M; scale: V }[] = [];
  for (const p of parts) {
    if (p.type === "group") continue;
    const chain: ModelPart[] = [];
    for (let c: ModelPart | undefined = p; c && !chain.includes(c); c = c.parent ? by.get(c.parent) : undefined) chain.unshift(c);
    if (chain.some(c => c.visible === false)) continue;
    if (!FIT[p.type]) return { ok: false, error: "Modelul are piese mesh sau torus (ex. import OBJ, Union). Publică-l în Shop și atașează-l din „Shop & this game”." };
    let pos: V = [0, 0, 0], rot: M = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], scale: V = [1, 1, 1];
    for (const c of chain) {
      const uneven = Math.abs(scale[0] - scale[1]) > 1e-3 || Math.abs(scale[1] - scale[2]) > 1e-3;
      if (uneven && (c.rx || c.ry || c.rz)) return { ok: false, error: "Un grup scalat inegal conține piese rotite; forma nu poate fi reprodusă exact în scenă." };
      const off = apply(rot, [c.x * scale[0], c.y * scale[1], c.z * scale[2]]);
      pos = [pos[0] + off[0], pos[1] + off[1], pos[2] + off[2]];
      rot = mul(rot, rotation(c.rx, c.ry, c.rz));
      scale = [scale[0] * c.sx, scale[1] * c.sy, scale[2] * c.sz];
    }
    found.push({ p, pos, rot, scale });
  }
  if (!found.length) return { ok: false, error: "Modelul nu are piese vizibile." };
  // baza modelului pe sol: jumatatea de inaltime a fiecarei piese, tinand cont de rotatie
  const bottom = Math.min(...found.map(f => {
    const half = f.p.type === "plane" ? [0.5, 0, 0.5] : [0.5, 0.5, 0.5];
    return f.pos[1] - f.rot[1].reduce((s, v, i) => s + Math.abs(v) * half[i] * Math.abs(f.scale[i]), 0);
  }));
  const objects = found.map(({ p, pos, rot, scale }): SceneObj => {
    const [sx, sy, sz] = scale.map((v, i) => round(Math.abs(v) * FIT[p.type][i]));
    let [x, y, z] = [pos[0] + at.x, pos[1] - bottom, pos[2] + at.z];
    if (p.type === "plane") { // placa din scena e desenata la baza celulei; o ridicam in centrul piesei
      const up = apply(rot, [0, 0.475 * sy, 0]);
      x += up[0]; y += up[1]; z += up[2];
    }
    const [rx, ry, rz] = euler(rot);
    const transparency = round(1 - (p.opacity ?? 1));
    return {
      id: newId(), type: p.type, name: p.name, folderId, color: p.color, scale: 1, sx, sy, sz, rx, ry, rz,
      x: round(x), y: round(y - 0.5 * sy), z: round(z), visible: true, solid: p.type !== "plane",
      ...(p.material && p.material !== "matte" ? { material: p.material as SceneMaterial } : {}),
      ...(transparency > 0 ? { transparency } : {}),
    };
  });
  return { ok: true, objects };
}
