// Coliziunea jucatorului cu obiectele din Studio, tinand cont de rotatie. Modul PUR (testat in collision.test.mts).
// - rotit in jurul verticalei: dreptunghi orientat (aluneci pe langa peretele inclinat)
// - rotit in trepte de 90 de grade: cutia exacta, cu dimensiunile schimbate intre ele
// - inclinat altfel: comportamentul vechi (rotatie ignorata), ca jocurile existente sa nu se schimbe
export type AABB = {
  minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number;
  // doar pentru cutiile rotite pe verticala: centru, jumatati de latura si axele locale proiectate pe podea
  obb?: { cx: number; cz: number; hx: number; hz: number; ux: number; uz: number; wx: number; wz: number };
};
type Solid = {
  type: string; x: number; y: number; z: number; scale: number; sx?: number; sy?: number; sz?: number;
  rx?: number; ry?: number; rz?: number; ex?: number; ey?: number; ez?: number;
};

// matricea de rotatie XYZ, ca in three.js
function matrix(o: Solid): number[][] {
  const d = Math.PI / 180;
  const [a, b, c] = [(o.rx ?? 0) * d, (o.ry ?? 0) * d, (o.rz ?? 0) * d];
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  return [
    [cb * cc, -cb * sc, sb],
    [ca * sc + sa * cc * sb, ca * cc - sa * sb * sc, -sa * cb],
    [sa * sc - ca * cc * sb, sa * cc + ca * sb * sc, ca * cb],
  ];
}

export function boxFor(o: Solid): AABB {
  const sx = o.scale * (o.sx ?? 1), sy = o.scale * (o.sy ?? 1), sz = o.scale * (o.sz ?? 1);
  const model = o.type === "model";
  const base = o.type === "sphere" ? 0.6 : o.type === "cylinder" ? 0.5 : o.type === "cone" ? 0.6 : o.type === "tree" ? 0.7 : 0.5;
  const hx = (model ? 0.5 * (o.ex ?? 1) : base) * sx;
  const hz = (model ? 0.5 * (o.ez ?? 1) : base) * sz;
  const hy = (model ? 0.5 * (o.ey ?? 1) : o.type === "plane" ? 0.025 : 0.5) * sy;
  // centrul cutiei fata de originea mesh-ului (mesh-ul sta la y + 0.5 * sy)
  const off = model ? ((o.ey ?? 1) - 1) * 0.5 * sy : o.type === "plane" ? -0.475 * sy : 0;
  const plain = (): AABB => ({ minX: o.x - hx, maxX: o.x + hx, minY: o.y, maxY: o.y + 2 * hy, minZ: o.z - hz, maxZ: o.z + hz });
  if (!o.rx && !o.ry && !o.rz) return plain();

  const m = matrix(o);
  const upright = Math.abs(m[1][1] - 1) < 1e-4 || Math.abs(m[1][1] + 1) < 1e-4;
  const stepped = m.every(row => row.every(v => Math.abs(v) < 1e-4 || Math.abs(Math.abs(v) - 1) < 1e-4));
  if (!upright && !stepped) return plain();

  const h = [hx, hy, hz];
  const ext = m.map(row => row.reduce((s, v, i) => s + Math.abs(v) * h[i], 0));
  const cx = o.x + m[0][1] * off, cy = o.y + 0.5 * sy + m[1][1] * off, cz = o.z + m[2][1] * off;
  const box: AABB = { minX: cx - ext[0], maxX: cx + ext[0], minY: cy - ext[1], maxY: cy + ext[1], minZ: cz - ext[2], maxZ: cz + ext[2] };
  if (!stepped) box.obb = { cx, cz, hx, hz, ux: m[0][0], uz: m[2][0], wx: m[0][2], wz: m[2][2] };
  return box;
}

export function insideFootprint(box: AABB, x: number, z: number): boolean {
  const q = box.obb;
  if (!q) return x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ;
  const dx = x - q.cx, dz = z - q.cz;
  return Math.abs(dx * q.ux + dz * q.uz) <= q.hx && Math.abs(dx * q.wx + dz * q.wz) <= q.hz;
}

// Daca pozitia noua intra in cutie, anuleaza doar componenta care a intrat (alunecare pe perete).
export function slide(box: AABB, prev: { x: number; z: number }, next: { x: number; z: number }, r: number): { x: number; z: number } {
  const q = box.obb;
  // in reperul cutiei; pentru cele nerotite reperul e chiar al lumii
  const [cx, cz, hx, hz, ux, uz, wx, wz] = q
    ? [q.cx, q.cz, q.hx, q.hz, q.ux, q.uz, q.wx, q.wz]
    : [(box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2, (box.maxX - box.minX) / 2, (box.maxZ - box.minZ) / 2, 1, 0, 0, 1];
  const local = (p: { x: number; z: number }) => [(p.x - cx) * ux + (p.z - cz) * uz, (p.x - cx) * wx + (p.z - cz) * wz];
  const [a, b] = local(next);
  if (!(Math.abs(a) < hx + r && Math.abs(b) < hz + r)) return next;
  const [pa, pb] = local(prev);
  const outA = Math.abs(pa) >= hx + r, outB = Math.abs(pb) >= hz + r;
  if (!outA && !outB) return prev;
  const na = outA ? pa : a, nb = outB ? pb : b;
  return { x: cx + na * ux + nb * wx, z: cz + na * uz + nb * wz };
}
