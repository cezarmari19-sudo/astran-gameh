// Rotire si scalare pentru mai multe obiecte in jurul unui pivot comun. Modul PUR (testat in groupTransform.test.mts).
// Totul se calculeaza din starea de la INCEPUTUL tragerii, deci nu se aduna erori de la un cadru la altul.
import { orbit } from "@/src/studio/objectTree";

type Vec = { x: number; y: number; z: number };
export type Transformable = Vec & { id: string; scale: number; sy?: number; rx?: number; ry?: number; rz?: number };
export type Rotation = { rx: number; ry: number; rz: number };
export type PivotMode = "center" | "first";

const round = (v: number) => Math.round(v * 1000) / 1000;
const halfHeight = (o: Transformable) => 0.5 * o.scale * (o.sy ?? 1);

// Centrul vizual: y din scena e baza obiectului, iar rotirea se face in jurul centrului (vezi applyTransform).
export const centerOf = (o: Transformable): Vec => ({ x: o.x, y: o.y + halfHeight(o), z: o.z });

export function pivotOf(roots: Transformable[], primary: Transformable, mode: PivotMode): Vec {
  if (mode === "first" || roots.length < 2) return centerOf(primary);
  const sum = roots.map(centerOf).reduce((a, c) => ({ x: a.x + c.x, y: a.y + c.y, z: a.z + c.z }), { x: 0, y: 0, z: 0 });
  return { x: sum.x / roots.length, y: sum.y / roots.length, z: sum.z / roots.length };
}

// `turn` roteste orientarea unui obiect (math-ul cu quaternioni ramane la apelant, langa three.js).
export function rotateGroup(group: Transformable[], pivot: Vec, axis: "x" | "y" | "z", deg: number, turn: (o: Transformable) => Rotation) {
  return new Map(group.map(o => {
    const c = orbit(centerOf(o), pivot, axis, deg);
    return [o.id, { x: c.x, y: round(c.y - halfHeight(o)), z: c.z, ...turn(o) }] as const;
  }));
}

// Scalare uniforma. Factorul e limitat pentru TOT grupul, ca proportiile sa nu se strice la margini.
export function scaleGroup(group: Transformable[], pivot: Vec, factor: number, step: number) {
  let f = Number.isFinite(factor) ? factor : 1;
  if (step > 0) f = Math.round(f / step) * step;
  const min = Math.max(...group.map(o => 0.05 / o.scale));
  const max = Math.min(...group.map(o => 10000 / o.scale));
  f = Math.min(max, Math.max(min, f));
  return new Map(group.map(o => {
    const c = centerOf(o);
    const scale = round(o.scale * f);
    const y = pivot.y + (c.y - pivot.y) * f - 0.5 * scale * (o.sy ?? 1);
    return [o.id, { x: round(pivot.x + (o.x - pivot.x) * f), y: round(y), z: round(pivot.z + (o.z - pivot.z) * f), scale }] as const;
  }));
}
