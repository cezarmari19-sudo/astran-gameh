// frontend/src/studio/lighting.ts
// Iluminarea scenei (Lighting editor): lumina ambientala, soarele (directional), ceata. Modul PUR, folosit de Studio si Play.
// Lipsa scene.lighting = EXACT aspectul de dinainte (jocurile vechi nu se schimba).
export type SceneLighting = {
  ambient?: number;       // 0..2   (implicit 0.55 in Play)
  ambientColor?: string;  // #rrggbb
  sun?: number;           // 0..3   (implicit 1.1)
  sunColor?: string;
  sunAzimuth?: number;    // 0..360 grade
  sunElevation?: number;  // 5..90 grade
  fog?: boolean;
  fogColor?: string;      // lipsa = culoarea cerului
  fogNear?: number;       // metri
  fogFar?: number;
};

export const LIGHTING_DEFAULTS = { ambient: 0.55, sun: 1.1, color: "#ffffff", fogNear: 20, fogFar: 120 } as const;
export const DEFAULT_SUN_POS: [number, number, number] = [5, 10, 4];   // pozitia veche a soarelui (Play)
const DEFAULT_AZ = 38.66, DEFAULT_EL = 57.42, SUN_DIST = 11.87;        // aceeasi directie exprimata in unghiuri
const HEX = /^#[0-9a-fA-F]{6}$/;

const num = (v: unknown, lo: number, hi: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined;

export function sunPosition(l?: SceneLighting): [number, number, number] {
  if (!l || (l.sunAzimuth === undefined && l.sunElevation === undefined)) return DEFAULT_SUN_POS;
  const az = ((l.sunAzimuth ?? DEFAULT_AZ) * Math.PI) / 180, el = ((l.sunElevation ?? DEFAULT_EL) * Math.PI) / 180;
  return [Math.cos(el) * Math.cos(az) * SUN_DIST, Math.sin(el) * SUN_DIST, Math.cos(el) * Math.sin(az) * SUN_DIST];
}

export type ResolvedLighting = {
  ambient: number; ambientColor: string; sun: number; sunColor: string;
  sunPos: [number, number, number]; fog: null | { color: string; near: number; far: number };
};

export function resolveLighting(l: SceneLighting | undefined, sky: string): ResolvedLighting {
  return {
    ambient: l?.ambient ?? LIGHTING_DEFAULTS.ambient,
    ambientColor: l?.ambientColor ?? LIGHTING_DEFAULTS.color,
    sun: l?.sun ?? LIGHTING_DEFAULTS.sun,
    sunColor: l?.sunColor ?? LIGHTING_DEFAULTS.color,
    sunPos: sunPosition(l),
    fog: l?.fog ? { color: l.fogColor ?? sky, near: l.fogNear ?? LIGHTING_DEFAULTS.fogNear, far: l.fogFar ?? LIGHTING_DEFAULTS.fogFar } : null,
  };
}

// Aplica o modificare si curata valorile (clamp, culori valide). Intoarce undefined cand nu mai ramane nimic.
export function patchLighting(cur: SceneLighting | undefined, patch: Partial<SceneLighting>): SceneLighting | undefined {
  const m: Record<string, unknown> = { ...(cur ?? {}), ...patch };
  const out: SceneLighting = {};
  const set = <K extends keyof SceneLighting>(k: K, v: SceneLighting[K] | undefined) => { if (v !== undefined) out[k] = v; };
  set("ambient", num(m.ambient, 0, 2)); set("sun", num(m.sun, 0, 3));
  set("sunAzimuth", num(m.sunAzimuth, 0, 360)); set("sunElevation", num(m.sunElevation, 5, 90));
  set("fogNear", num(m.fogNear, 0, 2000)); set("fogFar", num(m.fogFar, 1, 4000));
  for (const k of ["ambientColor", "sunColor", "fogColor"] as const) if (typeof m[k] === "string" && HEX.test(m[k] as string)) out[k] = (m[k] as string).toLowerCase();
  if (m.fog === true) out.fog = true;
  if (out.fogNear !== undefined && out.fogFar !== undefined && out.fogFar <= out.fogNear) out.fogFar = out.fogNear + 1;
  return Object.keys(out).length ? out : undefined;
}
