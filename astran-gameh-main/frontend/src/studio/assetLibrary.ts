// frontend/src/studio/assetLibrary.ts
// Import / Export de modele (Asset Manager). Modul PUR (fara React), testat in assetLibrary.test.mts.
//
// Securitate: importul NU are incredere in fisier. Aici facem doar o validare rapida de forma (tip, limite, radacina unica),
// ca sa dam o eroare clara inainte de retea; autoritatea ramane serverul (POST /studio/models -> validate_parts), care
// re-valideaza tot (tipuri de piese, mesh, limite) si seteaza proprietarul = utilizatorul curent. Din fisier trimitem DOAR
// `parts`: model_id / owner / data din fisier sunt ignorate, deci nu poti "importa" un model ca fiind al altcuiva.
export const MODEL_FILE_FORMAT = "astran-model";
export const MODEL_FILE_VERSION = 1;
export const MAX_IMPORT_CHARS = 2_000_000;
export const MAX_IMPORT_PARTS = 300;   // ca backend/astran_sandbox/studio_routes.MAX_PARTS
export const MAX_MODEL_NAME = 48;      // ca studio_routes.MAX_NAME_CHARS
export const ROOT_PART_ID = "root";
export const PART_TYPES = ["group", "cube", "sphere", "cylinder", "cone", "plane", "torus", "mesh"] as const;

export type ModelFileResult =
  | { ok: true; name: string; parts: Record<string, unknown>[] }
  | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function exportModelFile(model: { name?: string; parts: unknown[] }): string {
  return JSON.stringify({ format: MODEL_FILE_FORMAT, version: MODEL_FILE_VERSION, name: String(model.name ?? "Model").slice(0, MAX_MODEL_NAME), parts: model.parts });
}

export function parseModelFile(text: string): ModelFileResult {
  const raw = String(text ?? "").trim();
  if (!raw) return { ok: false, error: "Nu ai lipit nimic." };
  if (raw.length > MAX_IMPORT_CHARS) return { ok: false, error: "Fișierul e prea mare (max ~2 MB)." };
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return { ok: false, error: "Nu e JSON valid." }; }
  if (!isObj(data) || data.format !== MODEL_FILE_FORMAT) return { ok: false, error: "Nu e un fișier de model Astran (lipsește formatul „astran-model”)." };
  if (typeof data.version !== "number" || !Number.isInteger(data.version) || data.version < 1) return { ok: false, error: "Versiune de fișier invalidă." };
  if (data.version > MODEL_FILE_VERSION) return { ok: false, error: `Fișierul e din versiunea ${data.version}, mai nouă decât cea suportată (${MODEL_FILE_VERSION}). Actualizează aplicația.` };
  const parts = data.parts;
  if (!Array.isArray(parts) || parts.length < 1) return { ok: false, error: "Modelul nu are piese." };
  if (parts.length > MAX_IMPORT_PARTS) return { ok: false, error: `Prea multe piese (max ${MAX_IMPORT_PARTS}).` };
  const ids = new Set<string>();
  let root: Record<string, unknown> | null = null;
  for (const p of parts) {
    if (!isObj(p)) return { ok: false, error: "O piesă nu e un obiect." };
    if (typeof p.id !== "string" || !p.id || p.id.length > 64) return { ok: false, error: "O piesă are id invalid." };
    if (ids.has(p.id)) return { ok: false, error: `Id duplicat: ${p.id.slice(0, 20)}` };
    ids.add(p.id);
    if (typeof p.type !== "string" || !(PART_TYPES as readonly string[]).includes(p.type)) return { ok: false, error: `Tip de piesă necunoscut: ${String(p.type).slice(0, 20)}` };
    if (p.id === ROOT_PART_ID) root = p;
  }
  if (!root) return { ok: false, error: "Lipsește piesa-rădăcină („root”)." };
  if (root.type !== "group" || (root.parent !== null && root.parent !== undefined)) return { ok: false, error: "Rădăcina trebuie să fie un grup fără părinte." };
  for (const p of parts as Record<string, unknown>[]) {
    if (p.id !== ROOT_PART_ID && (typeof p.parent !== "string" || !ids.has(p.parent))) return { ok: false, error: "O piesă are un părinte inexistent." };
  }
  const name = typeof root.name === "string" && root.name.trim() ? root.name.trim().slice(0, MAX_MODEL_NAME) : "Imported model";
  return { ok: true, name, parts: parts as Record<string, unknown>[] };
}

// Redenumire: schimba numele piesei-radacina (numele modelului = numele radacinii, vezi studio_routes). null = nume gol.
export function renameParts<T extends { id?: unknown; name?: unknown }>(parts: readonly T[], newName: string): T[] | null {
  const n = newName.trim().slice(0, MAX_MODEL_NAME);
  if (!n) return null;
  return parts.map(p => (p.id === ROOT_PART_ID ? { ...p, name: n } : p));
}

export function matchesQuery(name: string, q: string): boolean {
  const t = q.trim().toLowerCase();
  return !t || String(name).toLowerCase().includes(t);
}
