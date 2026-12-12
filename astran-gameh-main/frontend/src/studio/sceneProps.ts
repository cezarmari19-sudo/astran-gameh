// frontend/src/studio/sceneProps.ts
// Logica PURA a panoului Properties (fara React / three.js), testabila cu node:test.
// Material, transparenta si atribute sunt proprietati REALE ale obiectului din scena: se randeaza si in Play
// (prin buildMesh din sceneShared.ts) si atributele se citesc din scripturi cu part:GetAttribute("nume").
export const SCENE_MATERIALS = ["matte", "glossy", "metal", "glass", "neon"] as const;
export type SceneMaterial = (typeof SCENE_MATERIALS)[number];
export type SceneAttrValue = string | number | boolean;
export type SceneAttrs = Record<string, SceneAttrValue>;

export const MAX_ATTRIBUTES = 16;                       // ca backend/astran_sandbox/scene_validation.MAX_ATTRIBUTES
export const ATTR_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
export const MAX_ATTR_TEXT = 128;

export function clamp01(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

// Opacitatea finala a unui obiect: spawn-urile raman semi-transparente, sticla e deja 40% opaca,
// iar Transparency (0..1) se aplica peste.
export function objectOpacity(o: { type: string; material?: string; transparency?: number }): number {
  if (o.type === "spawn") return 0.55;
  const base = o.material === "glass" ? 0.4 : 1;
  return base * (1 - clamp01(o.transparency));
}

// material lipsa = aspectul de dinainte (0.5 / 0.1), deci jocurile vechi arata IDENTIC
export function materialParams(kind?: string): { roughness: number; metalness: number; emissive: boolean } {
  switch (kind) {
    case "matte": return { roughness: 0.9, metalness: 0, emissive: false };
    case "glossy": return { roughness: 0.2, metalness: 0.1, emissive: false };
    case "metal": return { roughness: 0.3, metalness: 0.9, emissive: false };
    case "glass": return { roughness: 0.05, metalness: 0, emissive: false };
    case "neon": return { roughness: 0.5, metalness: 0, emissive: true };
    default: return { roughness: 0.5, metalness: 0.1, emissive: false };
  }
}

// "true"/"false" -> bool, numar finit -> number, altfel text (max 128)
export function parseAttrValue(text: string): SceneAttrValue {
  const t = text.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t !== "" && Number.isFinite(Number(t))) return Number(t);
  return text.slice(0, MAX_ATTR_TEXT);
}

export function formatAttrValue(v: SceneAttrValue): string {
  return typeof v === "string" ? v : String(v);
}

export type AttrResult = { ok: true; attrs: SceneAttrs } | { ok: false; error: string };

export function setAttribute(attrs: SceneAttrs | undefined, key: string, valueText: string): AttrResult {
  const k = key.trim();
  if (!ATTR_KEY_RE.test(k)) return { ok: false, error: "Nume invalid: litere, cifre și _, max 32, fără să înceapă cu cifră." };
  const cur = attrs ?? {};
  if (!(k in cur) && Object.keys(cur).length >= MAX_ATTRIBUTES) return { ok: false, error: `Maxim ${MAX_ATTRIBUTES} atribute pe obiect.` };
  return { ok: true, attrs: { ...cur, [k]: parseAttrValue(valueText) } };
}

// undefined cand nu mai ramane niciun atribut (ca obiectul sa nu poarte un camp gol)
export function removeAttribute(attrs: SceneAttrs | undefined, key: string): SceneAttrs | undefined {
  if (!attrs || !(key in attrs)) return attrs;
  const { [key]: _drop, ...rest } = attrs;
  return Object.keys(rest).length ? rest : undefined;
}
