// Cutia de coliziune a unui obiect din Studio care NU e ancorat. Modul PUR (testat in dynamicShape.test.mts).
type Dims = { type: string; scale: number; sx?: number; sy?: number; sz?: number; ex?: number; ey?: number; ez?: number };

export function dynamicHalfExtents(o: Dims) {
  const base: [number, number, number] =
    o.type === "model" ? [0.5 * (o.ex ?? 1), 0.5 * (o.ey ?? 1), 0.5 * (o.ez ?? 1)]
    : o.type === "sphere" ? [0.6, 0.6, 0.6]
    : o.type === "cylinder" ? [0.5, 0.6, 0.5]
    : o.type === "cone" ? [0.6, 0.6, 0.6]
    : o.type === "tree" ? [0.7, 0.8, 0.7]
    : [0.5, 0.5, 0.5];
  const s = [o.sx ?? 1, o.sy ?? 1, o.sz ?? 1];
  const [x, y, z] = base.map((b, i) => Math.max(0.01, b * o.scale * s[i]));
  return { x, y, z };
}
