// frontend/src/studio/characterConfig.ts
// Avatar Editor: personalizarea personajului unui joc, peste modelul ales ca Player Character (modelul nu se modifica).
// Modul PUR (fara React / three.js), testat in characterConfig.test.mts. Aceleasi limite ca backend/astran_sandbox/character_config.py.
// effectiveParts() e folosit de Play (randare) si de editor (previzualizare), deci arata la fel in ambele.
export type AccessoryType = "cube" | "sphere" | "cylinder" | "cone";
export type Accessory = { id: string; type: AccessoryType; parent?: string; x: number; y: number; z: number; sx: number; sy: number; sz: number; color: string };
export type CharacterConfig = {
  scale?: number; sx?: number; sy?: number; sz?: number;
  colors?: Record<string, string>;
  hidden?: string[];
  accessories?: Accessory[];
};

export const MAX_ACCESSORIES = 8;
export const SCALE_RANGE = [0.5, 2.5] as const;
export const PROPORTION_RANGE = [0.5, 2.0] as const;
export const ACC_OFFSET = 3;
export const ACC_SIZE = [0.05, 3] as const;
export const ACCESSORY_TYPES: AccessoryType[] = ["cube", "sphere", "cylinder", "cone"];

const clamp = (v: number, [lo, hi]: readonly [number, number] | readonly number[]) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
const r2 = (v: number) => Math.round(v * 100) / 100;

// scoate valorile implicite si colectiile goale; {} = fara personalizare
export function cleanConfig(c: CharacterConfig): CharacterConfig {
  const o: CharacterConfig = {};
  for (const k of ["scale", "sx", "sy", "sz"] as const) if (typeof c[k] === "number" && c[k] !== 1) o[k] = c[k];
  if (c.colors && Object.keys(c.colors).length) o.colors = c.colors;
  if (c.hidden && c.hidden.length) o.hidden = c.hidden;
  if (c.accessories && c.accessories.length) o.accessories = c.accessories;
  return o;
}

export function patchGlobal(c: CharacterConfig, p: Partial<Pick<CharacterConfig, "scale" | "sx" | "sy" | "sz">>): CharacterConfig {
  const n: CharacterConfig = { ...c };
  if (p.scale !== undefined) n.scale = r2(clamp(p.scale, SCALE_RANGE));
  for (const k of ["sx", "sy", "sz"] as const) if (p[k] !== undefined) n[k] = r2(clamp(p[k]!, PROPORTION_RANGE));
  return cleanConfig(n);
}

export function setPartColor(c: CharacterConfig, partId: string, color: string | null): CharacterConfig {
  const colors = { ...(c.colors ?? {}) };
  if (color === null) delete colors[partId]; else colors[partId] = color.toLowerCase();
  return cleanConfig({ ...c, colors });
}

export function toggleHidden(c: CharacterConfig, partId: string): CharacterConfig {
  const h = c.hidden ?? [];
  return cleanConfig({ ...c, hidden: h.includes(partId) ? h.filter(x => x !== partId) : [...h, partId] });
}

export function addAccessory(c: CharacterConfig, a: Accessory): CharacterConfig {
  const list = c.accessories ?? [];
  if (list.length >= MAX_ACCESSORIES || list.some(x => x.id === a.id)) return c;
  return cleanConfig({ ...c, accessories: [...list, normalizeAccessory(a)] });
}

export function updateAccessory(c: CharacterConfig, id: string, p: Partial<Accessory>): CharacterConfig {
  return cleanConfig({ ...c, accessories: (c.accessories ?? []).map(a => (a.id === id ? normalizeAccessory({ ...a, ...p, id: a.id }) : a)) });
}

export function removeAccessory(c: CharacterConfig, id: string): CharacterConfig {
  return cleanConfig({ ...c, accessories: (c.accessories ?? []).filter(a => a.id !== id) });
}

function normalizeAccessory(a: Accessory): Accessory {
  const o: Accessory = {
    ...a,
    x: r2(clamp(a.x, [-ACC_OFFSET, ACC_OFFSET])), y: r2(clamp(a.y, [-ACC_OFFSET, ACC_OFFSET])), z: r2(clamp(a.z, [-ACC_OFFSET, ACC_OFFSET])),
    sx: r2(clamp(a.sx, ACC_SIZE)), sy: r2(clamp(a.sy, ACC_SIZE)), sz: r2(clamp(a.sz, ACC_SIZE)),
  };
  if (!/^#[0-9a-fA-F]{6}$/.test(o.color)) o.color = "#cccccc";
  return o;
}

export const totalScale = (c: CharacterConfig) => ({ x: (c.sx ?? 1) * (c.scale ?? 1), y: (c.sy ?? 1) * (c.scale ?? 1), z: (c.sz ?? 1) * (c.scale ?? 1) });

export type PartLike = { id: string; type: string; parent: string | null; x: number; y: number; z: number; sx: number; sy: number; sz: number; color: string; visible: boolean; name?: string };

// Piesele modelului cu culorile/vizibilitatea din config + accesoriile ca piese suplimentare (aceeasi forma ca o piesa de model,
// deci Play le construieste cu acelasi createObject). Un accesoriu cu parinte inexistent se ataseaza la radacina.
export function effectiveParts<T extends PartLike>(parts: readonly T[], cfg: CharacterConfig | null | undefined): any[] {
  const c = cfg ?? {};
  const hidden = new Set(c.hidden ?? []);
  const out: any[] = parts.map(p => ({
    ...p,
    color: c.colors?.[p.id] ?? p.color,
    visible: hidden.has(p.id) ? false : p.visible,
  }));
  const ids = new Set(parts.map(p => p.id));
  const root = parts.find(p => p.parent === null)?.id ?? null;
  for (const a of c.accessories ?? []) {
    const parent = a.parent && ids.has(a.parent) ? a.parent : root;
    out.push({
      id: `acc_${a.id}`, name: a.id, type: a.type, parent, x: a.x, y: a.y, z: a.z, rx: 0, ry: 0, rz: 0,
      sx: a.sx, sy: a.sy, sz: a.sz, color: a.color, material: "matte", opacity: 1, visible: true,
    });
  }
  return out;
}

export type FrontItem = { id: string; type: string; color: string; cx: number; cy: number; w: number; h: number; accessory: boolean };

// Vedere SCHEMATICA din fata (x orizontal, y vertical, in unitatile modelului): pozitiile se aduna pe lantul de parinti, tinand
// cont de scalele lor; rotatiile se ignora. Serveste doar ca previzualizare de proportii/culori/accesorii, nu e randare 3D.
export function frontView(parts: readonly PartLike[], cfg: CharacterConfig | null | undefined): { items: FrontItem[]; minX: number; maxX: number; minY: number; maxY: number } {
  const eff = effectiveParts(parts, cfg) as (PartLike & { name?: string })[];
  const byId = new Map(eff.map(p => [p.id, p]));
  const g = totalScale(cfg ?? {});
  const items: FrontItem[] = [];
  for (const p of eff) {
    if (p.type === "group") continue;
    let x = 0, y = 0, sx = 1, sy = 1, visible = true;
    const chain: PartLike[] = [];
    const seen = new Set<string>();
    for (let cur: PartLike | undefined = p; cur && !seen.has(cur.id); cur = cur.parent ? byId.get(cur.parent) : undefined) { seen.add(cur.id); chain.unshift(cur); }
    for (const q of chain) {
      if (!q.visible) visible = false;
      x += q.x * sx; y += q.y * sy;
      sx *= q.sx; sy *= q.sy;
    }
    if (!visible) continue;
    items.push({ id: p.id, type: p.type, color: p.color, cx: x * g.x, cy: y * g.y, w: sx * g.x, h: (p.type === "plane" ? 0.05 : 1) * sy * g.y, accessory: p.id.startsWith("acc_") });
  }
  const minX = Math.min(0, ...items.map(i => i.cx - i.w / 2)), maxX = Math.max(0, ...items.map(i => i.cx + i.w / 2));
  const minY = Math.min(0, ...items.map(i => i.cy - i.h / 2)), maxY = Math.max(0, ...items.map(i => i.cy + i.h / 2));
  return { items, minX, maxX, minY, maxY };
}
