// Union / Subtract intre doua mesh-uri inchise (algoritm BSP). Modul PUR (testat in csg.test.mts).
import { type MeshData, triangulateFace, meshWithinLimits } from "@/src/studio3d/meshData";

type V = [number, number, number];
type Poly = { v: V[]; n: V; w: number };
const EPS = 1e-5;
const MAX_INPUT_TRIS = 4000; // peste atat BSP-ul devine prea lent pe telefon

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp = (a: V, b: V, t: number): V => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const flip = (p: Poly): Poly => ({ v: p.v.slice().reverse(), n: [-p.n[0], -p.n[1], -p.n[2]], w: -p.w });

function triangles(m: MeshData): Poly[] {
  const at = (i: number): V => [m.v[i * 3], m.v[i * 3 + 1], m.v[i * 3 + 2]];
  const out: Poly[] = [];
  for (const face of m.f) {
    const t = triangulateFace(m, face);
    for (let i = 0; i < t.length; i += 3) {
      const v: V[] = [at(t[i]), at(t[i + 1]), at(t[i + 2])];
      const n = cross(sub(v[1], v[0]), sub(v[2], v[0]));
      const len = Math.hypot(n[0], n[1], n[2]);
      if (len < 1e-10) continue;
      const unit: V = [n[0] / len, n[1] / len, n[2] / len];
      out.push({ v, n: unit, w: dot(unit, v[0]) });
    }
  }
  return out;
}

// Solid inchis: suma vectorilor de arie e zero (tolereaza si mesh-urile rezultate dintr-un CSG anterior).
export function isSolidMesh(m: MeshData): boolean {
  const sum: V = [0, 0, 0];
  let area = 0;
  for (const p of triangles(m)) {
    const c = cross(sub(p.v[1], p.v[0]), sub(p.v[2], p.v[0]));
    sum[0] += c[0]; sum[1] += c[1]; sum[2] += c[2];
    area += Math.hypot(c[0], c[1], c[2]);
  }
  return area > 0 && Math.hypot(sum[0], sum[1], sum[2]) / area < 1e-2;
}

class Node {
  plane: { n: V; w: number } | null = null;
  front: Node | null = null;
  back: Node | null = null;
  polys: Poly[] = [];

  // imparte un poligon fata de planul nodului
  split(p: Poly, coFront: Poly[], coBack: Poly[], front: Poly[], back: Poly[]) {
    const { n, w } = this.plane!;
    const side = p.v.map(v => { const d = dot(n, v) - w; return d < -EPS ? 2 : d > EPS ? 1 : 0; });
    const type = side.reduce<number>((a, s) => a | s, 0);
    if (type === 0) (dot(n, p.n) > 0 ? coFront : coBack).push(p);
    else if (type === 1) front.push(p);
    else if (type === 2) back.push(p);
    else {
      const f: V[] = [], b: V[] = [];
      p.v.forEach((v, i) => {
        const j = (i + 1) % p.v.length;
        if (side[i] !== 2) f.push(v);
        if (side[i] !== 1) b.push(v);
        if ((side[i] | side[j]) === 3) {
          const t = (w - dot(n, v)) / dot(n, sub(p.v[j], v));
          const x = lerp(v, p.v[j], t);
          f.push(x); b.push(x);
        }
      });
      if (f.length >= 3) front.push({ v: f, n: p.n, w: p.w });
      if (b.length >= 3) back.push({ v: b, n: p.n, w: p.w });
    }
  }
  build(list: Poly[]) {
    if (!list.length) return;
    this.plane ??= { n: list[0].n, w: list[0].w };
    const front: Poly[] = [], back: Poly[] = [];
    for (const p of list) this.split(p, this.polys, this.polys, front, back);
    if (front.length) (this.front ??= new Node()).build(front);
    if (back.length) (this.back ??= new Node()).build(back);
  }
  clip(list: Poly[]): Poly[] {
    if (!this.plane) return list.slice();
    let front: Poly[] = [], back: Poly[] = [];
    for (const p of list) this.split(p, front, back, front, back);
    if (this.front) front = this.front.clip(front);
    back = this.back ? this.back.clip(back) : [];
    return front.concat(back);
  }
  clipTo(other: Node) {
    this.polys = other.clip(this.polys);
    this.front?.clipTo(other);
    this.back?.clipTo(other);
  }
  invert() {
    this.polys = this.polys.map(flip);
    if (this.plane) this.plane = { n: [-this.plane.n[0], -this.plane.n[1], -this.plane.n[2]], w: -this.plane.w };
    this.front?.invert();
    this.back?.invert();
    [this.front, this.back] = [this.back, this.front];
  }
  all(): Poly[] {
    return this.polys.concat(this.front?.all() ?? [], this.back?.all() ?? []);
  }
}

const tree = (p: Poly[]) => { const n = new Node(); n.build(p); return n; };

// inapoi la MeshData, lipind varfurile identice
function weld(polys: Poly[]): MeshData {
  const v: number[] = [];
  const f: number[][] = [];
  const index = new Map<string, number>();
  for (const p of polys) {
    const face: number[] = [];
    for (const pt of p.v) {
      const c = pt.map(x => Math.round(x * 10000) / 10000);
      const key = c.join(",");
      let i = index.get(key);
      if (i === undefined) { i = v.length / 3; v.push(...c); index.set(key, i); }
      if (!face.includes(i)) face.push(i);
    }
    if (face.length >= 3) f.push(face);
  }
  return { v, f };
}

export type BooleanOp = "union" | "subtract";
export type BooleanResult = { ok: true; mesh: MeshData } | { ok: false; error: string };

export function booleanMesh(base: MeshData, others: MeshData[], op: BooleanOp): BooleanResult {
  const all = [base, ...others];
  if (!all.every(isSolidMesh)) return { ok: false, error: "Union/Subtract merg doar pe forme închise (nu Plane sau mesh cu fețe lipsă)." };
  let current = triangles(base);
  for (const other of others) {
    const bPolys = triangles(other);
    if (current.length + bPolys.length > MAX_INPUT_TRIS) return { ok: false, error: "Formele sunt prea detaliate pentru această operație." };
    const a = tree(current), b = tree(bPolys);
    if (op === "union") {
      a.clipTo(b); b.clipTo(a); b.invert(); b.clipTo(a); b.invert(); a.build(b.all());
    } else {
      a.invert(); a.clipTo(b); b.clipTo(a); b.invert(); b.clipTo(a); b.invert(); a.build(b.all()); a.invert();
    }
    current = a.all();
  }
  const mesh = weld(current);
  if (!mesh.f.length) return { ok: false, error: "Rezultatul e gol: forma de bază e complet acoperită." };
  if (!meshWithinLimits(mesh)) return { ok: false, error: "Rezultatul depășește limita de vertexuri/fețe." };
  return { ok: true, mesh };
}
