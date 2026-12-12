// frontend/src/studio/uiLayout.ts
// UI Editor: modelul interfetei jocului (butoane, text, cadre, iconite) + layout-ul. Modul PUR (fara React), testat in
// uiLayout.test.mts. Interfata se salveaza in scena (scene.ui), se vede identic in editor (preview pe mai multe rezolutii)
// si in Play. Pozitionare: fiecare element are un punct de ANCORA (ax, ay in 0..1) in parinte; acelasi punct e si pivotul
// elementului, deci ax=1 inseamna "lipit de dreapta", ax=0.5 "centrat", iar offset-ul (ox, oy, in px) il muta fata de ancora.
export type UiType = "frame" | "text" | "button" | "icon";
export type UiAction =
  | { kind: "none" }
  | { kind: "show" | "hide" | "toggle"; target: string }   // arata / ascunde / comuta un alt element
  | { kind: "respawn" }                                     // jucatorul reapare la spawn
  | { kind: "leave" };                                      // iesire din joc

export type UiElement = {
  id: string;
  type: UiType;
  name: string;
  parentId?: string;       // frame-ul parinte (lipsa = ecranul)
  ax: number; ay: number;  // ancora/pivot 0..1
  ox: number; oy: number;  // offset in px fata de ancora
  w: number; h: number;    // dimensiuni in px
  fill?: boolean;          // true = ocupa tot parintele (ignora w/h/offset)
  color: string;           // fundal (#rrggbb)
  transparency: number;    // 0 opac .. 1 invizibil (fundalul)
  radius: number;          // colturi rotunjite, px
  text?: string;           // text / eticheta (text, button)
  textColor?: string;
  fontSize?: number;
  icon?: string;           // numele unei iconite din setul MaterialCommunityIcons (icon)
  visible: boolean;        // vizibil la pornirea jocului
  action?: UiAction;       // doar butoane
};

export const UI_MAX_ELEMENTS = 200;   // ca backend scene_validation.UI_MAX_ELEMENTS
export const UI_MAX_TEXT = 200;

export const RESOLUTIONS = [
  { id: "phone-l", label: "Phone landscape", w: 844, h: 390 },
  { id: "phone-p", label: "Phone portrait", w: 390, h: 844 },
  { id: "tablet", label: "Tablet", w: 1024, h: 768 },
  { id: "desktop", label: "Desktop", w: 1280, h: 720 },
] as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

export function newElement(type: UiType, id: string, name?: string): UiElement {
  const base: UiElement = {
    id, type, name: name ?? type[0].toUpperCase() + type.slice(1), ax: 0.5, ay: 0.5, ox: 0, oy: 0, w: 160, h: 48,
    color: "#1f2937", transparency: 0, radius: 8, visible: true,
  };
  if (type === "frame") return { ...base, w: 240, h: 160, transparency: 0.2 };
  if (type === "text") return { ...base, w: 200, h: 32, transparency: 1, text: "Text", textColor: "#ffffff", fontSize: 18 };
  if (type === "button") return { ...base, color: "#2563eb", text: "Button", textColor: "#ffffff", fontSize: 16, action: { kind: "none" } };
  return { ...base, w: 48, h: 48, transparency: 1, icon: "star", textColor: "#ffffff" }; // icon
}

export type Rect = { x: number; y: number; w: number; h: number };

// pozitia unui element IN parinte (parintele are dimensiunea pw x ph), in px relativ la colt stanga-sus al parintelui
export function layoutRect(el: Pick<UiElement, "ax" | "ay" | "ox" | "oy" | "w" | "h" | "fill">, pw: number, ph: number): Rect {
  if (el.fill) return { x: 0, y: 0, w: pw, h: ph };
  const w = Math.max(0, el.w), h = Math.max(0, el.h);
  return { x: el.ax * pw + el.ox - el.ax * w, y: el.ay * ph + el.oy - el.ay * h, w, h };
}

// rect-ul ABSOLUT (in ecran W x H), tinand cont de lantul de parinti; null daca lantul e stricat (parinte lipsa / ciclu)
export function absoluteRect(els: readonly UiElement[], id: string, W: number, H: number): Rect | null {
  const chain: UiElement[] = [];
  let cur = els.find(e => e.id === id);
  const seen = new Set<string>();
  while (cur) {
    if (seen.has(cur.id)) return null;
    seen.add(cur.id);
    chain.unshift(cur);
    if (!cur.parentId) break;
    const p = els.find(e => e.id === cur!.parentId);
    if (!p || p.type !== "frame") return null;
    cur = p;
  }
  if (chain.length === 0) return null;
  let r: Rect = { x: 0, y: 0, w: W, h: H };
  for (const e of chain) {
    const l = layoutRect(e, r.w, r.h);
    r = { x: r.x + l.x, y: r.y + l.y, w: l.w, h: l.h };
  }
  return r;
}

export const descendantIds = (els: readonly UiElement[], id: string): Set<string> => {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) { grew = false; for (const e of els) if (e.parentId && out.has(e.parentId) && !out.has(e.id)) { out.add(e.id); grew = true; } }
  return out;
};

// ---- mutatii pure (intorc lista noua; merg cu setScene => Undo/Redo) ----
export function addElement(els: readonly UiElement[], el: UiElement): UiElement[] {
  if (els.length >= UI_MAX_ELEMENTS || els.some(e => e.id === el.id)) return els.slice();
  return [...els, el];
}

export function updateElement(els: readonly UiElement[], id: string, patch: Partial<UiElement>): UiElement[] {
  return els.map(e => {
    if (e.id !== id) return e;
    const n: UiElement = { ...e, ...patch, id: e.id, type: e.type };
    n.ax = clamp(n.ax, 0, 1); n.ay = clamp(n.ay, 0, 1);
    n.w = clamp(n.w, 0, 4000); n.h = clamp(n.h, 0, 4000);
    n.ox = clamp(n.ox, -4000, 4000); n.oy = clamp(n.oy, -4000, 4000);
    n.transparency = clamp(n.transparency, 0, 1); n.radius = clamp(n.radius, 0, 200);
    if (n.fontSize !== undefined) n.fontSize = clamp(n.fontSize, 8, 96);
    if (n.text !== undefined) n.text = n.text.slice(0, UI_MAX_TEXT);
    n.name = (n.name ?? "").slice(0, 48) || e.name;
    return n;
  });
}

// sterge elementul SI descendentii lui; butoanele care vizau un element sters isi pierd actiunea
export function removeElement(els: readonly UiElement[], id: string): UiElement[] {
  const gone = descendantIds(els, id);
  return els.filter(e => !gone.has(e.id)).map(e => {
    const a = e.action;
    return a && "target" in a && gone.has(a.target) ? { ...e, action: { kind: "none" } as UiAction } : e;
  });
}

export function duplicateElement(els: readonly UiElement[], id: string, newId: string): UiElement[] {
  const src = els.find(e => e.id === id);
  if (!src || els.length >= UI_MAX_ELEMENTS) return els.slice();
  const copy: UiElement = { ...src, id: newId, name: `${src.name} copy`.slice(0, 48), ox: src.ox + 12, oy: src.oy + 12 };
  const i = els.findIndex(e => e.id === id);
  return [...els.slice(0, i + 1), copy, ...els.slice(i + 1)];
}

// ordinea in lista = ordinea de desenare (ultimul e deasupra); muta cu un pas
export function reorderElement(els: readonly UiElement[], id: string, dir: -1 | 1): UiElement[] {
  const i = els.findIndex(e => e.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= els.length) return els.slice();
  const out = els.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// parinte nou: doar un frame, nu el insusi / un descendent (ciclu); null = ecranul
export function reparentElement(els: readonly UiElement[], id: string, parentId: string | null): UiElement[] {
  if (parentId !== null) {
    const p = els.find(e => e.id === parentId);
    if (!p || p.type !== "frame" || descendantIds(els, id).has(parentId)) return els.slice();
  }
  return els.map(e => {
    if (e.id !== id) return e;
    if (parentId === null) { const { parentId: _drop, ...rest } = e; return rest; }
    return { ...e, parentId };
  });
}

// presetari de ancora (grila 3x3) cu offset 0 (+ margine pe margini, ca elementul sa nu stea lipit de marginea ecranului)
export function anchorPreset(col: 0 | 1 | 2, row: 0 | 1 | 2, margin = 12): Pick<UiElement, "ax" | "ay" | "ox" | "oy"> {
  const a = [0, 0.5, 1];
  return { ax: a[col], ay: a[row], ox: col === 0 ? margin : col === 2 ? -margin : 0, oy: row === 0 ? margin : row === 2 ? -margin : 0 };
}

// elementele vizibile initial, ca set de id-uri ascunse -> starea de rulare a lui Play (butoanele o schimba)
export const initialHidden = (els: readonly UiElement[]): Set<string> => new Set(els.filter(e => !e.visible).map(e => e.id));
export function applyAction(hidden: ReadonlySet<string>, action: UiAction | undefined): Set<string> {
  const next = new Set(hidden);
  if (!action || !("target" in action)) return next;
  if (action.kind === "show") next.delete(action.target);
  else if (action.kind === "hide") next.add(action.target);
  else if (action.kind === "toggle") { if (next.has(action.target)) next.delete(action.target); else next.add(action.target); }
  return next;
}
// un element e afisat doar daca el SI toti parintii lui sunt vizibili
export function isShown(els: readonly UiElement[], hidden: ReadonlySet<string>, id: string): boolean {
  let cur = els.find(e => e.id === id);
  const seen = new Set<string>();
  while (cur) {
    if (hidden.has(cur.id) || seen.has(cur.id)) return false;
    seen.add(cur.id);
    cur = cur.parentId ? els.find(e => e.id === cur!.parentId) : undefined;
  }
  return !!els.find(e => e.id === id);
}
