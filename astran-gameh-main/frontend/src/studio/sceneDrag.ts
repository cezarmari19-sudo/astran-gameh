// Calculele pentru tragerea gizmo-ului in editorul de scena. Modul PUR (testat in sceneDrag.test.mts).
export type DragAxis = "x" | "y" | "z";
export type DragStart = { x: number; y: number; z: number; sx?: number; sy?: number; sz?: number; scale: number };
export const SNAP = { move: 0.5, rotate: 15, scale: 0.1 };

export function snapTo(v: number, step: number): number {
  return Math.round((step > 0 ? Math.round(v / step) * step : v) * 1000) / 1000;
}

// Se rotunjeste DEPLASAREA, nu pozitia: un obiect asezat intre linii nu sare la apucare.
export function movePatch(o: DragStart, delta: Partial<Record<DragAxis, number>>, step: number) {
  const out: Partial<Record<DragAxis, number>> = {};
  for (const a of Object.keys(delta) as DragAxis[]) out[a] = snapTo(o[a] + snapTo(delta[a]!, step), 0);
  return out;
}

// axis null = scalare uniforma (manerul din centru).
export function scalePatch(o: DragStart, axis: DragAxis | null, factor: number, step: number) {
  const f = Number.isFinite(factor) ? factor : 1;
  const next = (v: number) => Math.max(0.05, Math.min(10000, snapTo(v * f, step)));
  if (!axis) return { scale: next(o.scale) };
  const key = ({ x: "sx", y: "sy", z: "sz" } as const)[axis];
  return { [key]: next(o[key] ?? 1) };
}

// Aceeasi deplasare pentru toate obiectele din grup: distantele dintre ele raman neschimbate.
export function moveMany<T extends DragStart & { id: string }>(all: T[], group: T[], delta: Partial<Record<DragAxis, number>>, step: number): T[] {
  const patches = new Map(group.map(o => [o.id, movePatch(o, delta, step)]));
  return all.map(o => (patches.has(o.id) ? { ...o, ...patches.get(o.id) } : o));
}

// Treptele de snapping; 0 = oprit. Butonul cu magnet trece prin ele pe rand.
const LEVELS = { move: [0, 0.25, 0.5, 1, 2], rotate: [0, 5, 15, 45, 90], scale: [0, 0.05, 0.1, 0.25, 0.5] };
export const DEFAULT_SNAP = 2;
export const nextSnap = (level: number) => (level + 1) % LEVELS.move.length;
export const snapStep = (level: number, mode: keyof typeof LEVELS) => LEVELS[mode][level] ?? 0;
