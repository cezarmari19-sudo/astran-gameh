// frontend/src/studio/pluginOps.ts
// Plugin System, faza 1: un plugin e un script Luau care ruleaza in sandbox-ul EXISTENT (fara retea, fara acces la backend sau la
// datele utilizatorilor). Plugin-ul NU modifica proiectul direct: sandbox-ul intoarce o lista de operatii (create / set / destroy),
// iar AICI le traducem in editari de scena, pe baza unei liste albe si a PERMISIUNILOR declarate de plugin. Nimic din ce nu e
// permis explicit nu se aplica. Modul PUR, testat in pluginOps.test.mts.
//
// Plugin-ul vede scena ca `workspace` (obiectele ca piese, cu nume / pozitie / culoare / marime / atribute) si selectia curenta
// prin atributul `Selected` (vezi pluginSceneSnapshot): part:GetAttribute("Selected") == true.
export type PluginPermission = "scene.create" | "scene.modify" | "scene.delete";
export const PLUGIN_PERMISSIONS: { id: PluginPermission; label: string }[] = [
  { id: "scene.create", label: "Create objects" },
  { id: "scene.modify", label: "Modify objects (position, color, size, shape)" },
  { id: "scene.delete", label: "Delete objects" },
];

export const MAX_PLUGIN_OPS = 500;          // operatii luate in considerare dintr-o rulare
export const MAX_PLUGIN_CREATES = 200;      // obiecte noi dintr-o rulare
export const SCENE_OBJECT_LIMIT = 1000;     // ca backend scene_validation.MAX_SCENE_OBJECTS
const COORD = 2000;

export type PluginOp = {
  op?: string; id?: string; type?: string; x?: number; y?: number; z?: number; color?: string; scale?: number; name?: string;
  [k: string]: unknown;
};

type Obj = { id: string; type: string; x: number; y: number; z: number; color: string; scale: number; name?: string; locked?: boolean; attributes?: Record<string, unknown>; [k: string]: unknown };
type SceneLike = { objects: Obj[]; [k: string]: unknown };

// forme pe care sandbox-ul le poate emite -> tipuri din scena Studio ("pyramid" nu exista in Studio: devine con)
const TYPE_MAP: Record<string, string> = { cube: "cube", sphere: "sphere", cylinder: "cylinder", cone: "cone", pyramid: "cone" };
const HEX = /^#[0-9a-fA-F]{6}$/;
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const cleanName = (s: unknown) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64) : "");

export type PluginResult = {
  scene: SceneLike;
  created: number; modified: number; deleted: number;
  ignored: number;                  // operatii fara efect in editor (fizica, material, lume)
  rejected: string[];               // motive pentru operatiile refuzate (max 20)
  truncated: boolean;               // lista de operatii a depasit MAX_PLUGIN_OPS
};

// Copie a scenei pentru plugin: doar obiectele, cu atributul Selected pe cele selectate (fara a depasi limita de 16 atribute)
export function pluginSceneSnapshot(scene: SceneLike, selection: readonly string[]): { objects: Obj[] } {
  const sel = new Set(selection);
  return {
    objects: scene.objects.map(o => {
      const attrs = o.attributes ? { ...o.attributes } : {};
      if (sel.has(o.id) && (Object.keys(attrs).length < 16 || "Selected" in attrs)) attrs.Selected = true;
      return Object.keys(attrs).length ? { ...o, attributes: attrs } : { ...o };
    }),
  };
}

export function applyPluginOps(
  scene: SceneLike, ops: readonly PluginOp[], permissions: readonly PluginPermission[], newId: () => string,
): PluginResult {
  const allowed = new Set(permissions);
  const objects: Obj[] = scene.objects.map(o => ({ ...o }));
  const byId = new Map(objects.map(o => [o.id, o]));
  const mapped = new Map<string, string>();          // id din plugin ("s1") -> id real
  const rejected: string[] = [];
  const reject = (m: string) => { if (rejected.length < 20) rejected.push(m); };
  let created = 0, modified = 0, deleted = 0, ignored = 0;
  const touched = new Set<string>(), createdIds = new Set<string>();
  const list = ops.slice(0, MAX_PLUGIN_OPS);
  const resolve = (id: unknown): Obj | undefined => (typeof id === "string" ? byId.get(mapped.get(id) ?? id) : undefined);

  for (const op of list) {
    if (!op || typeof op !== "object") { ignored++; continue; }
    if (op.op === "create") {
      if (!allowed.has("scene.create")) { reject("create: lipseste permisiunea scene.create"); continue; }
      if (created >= MAX_PLUGIN_CREATES) { reject(`create: limita de ${MAX_PLUGIN_CREATES} obiecte noi pe rulare`); continue; }
      if (objects.length >= SCENE_OBJECT_LIMIT) { reject(`create: scena are deja ${SCENE_OBJECT_LIMIT} obiecte`); continue; }
      const type = TYPE_MAP[String(op.type)];
      if (!type) { reject(`create: forma necunoscuta „${String(op.type).slice(0, 20)}”`); continue; }
      const id = newId();
      const o: Obj = {
        id, type,
        x: fin(op.x) ? clamp(op.x, -COORD, COORD) : 0, y: fin(op.y) ? clamp(op.y, -COORD, COORD) : 0, z: fin(op.z) ? clamp(op.z, -COORD, COORD) : 0,
        color: typeof op.color === "string" && HEX.test(op.color) ? op.color.toLowerCase() : "#a3a3a3",
        scale: fin(op.scale) ? clamp(op.scale, 0.05, 200) : 1,
      };
      const name = cleanName(op.name);
      if (name && name !== "Part") o.name = name;
      objects.push(o); byId.set(id, o);
      if (typeof op.id === "string") mapped.set(op.id, id);
      createdIds.add(id); created++;
    } else if (op.op === "set") {
      if (!allowed.has("scene.modify")) { reject("set: lipseste permisiunea scene.modify"); continue; }
      const o = resolve(op.id);
      if (!o) { reject(`set: obiect inexistent „${String(op.id).slice(0, 20)}”`); continue; }
      if (o.locked) { reject(`set: „${o.name ?? o.type}” e blocat (Locked)`); continue; }
      let any = false;
      if (fin(op.x)) { o.x = clamp(op.x, -COORD, COORD); any = true; }
      if (fin(op.y)) { o.y = clamp(op.y, -COORD, COORD); any = true; }
      if (fin(op.z)) { o.z = clamp(op.z, -COORD, COORD); any = true; }
      if (typeof op.color === "string" && HEX.test(op.color)) { o.color = op.color.toLowerCase(); any = true; }
      if (fin(op.scale)) { o.scale = clamp(op.scale, 0.05, 200); any = true; }
      if (typeof op.type === "string" && TYPE_MAP[op.type] && o.type !== "model" && o.type !== "spawn") { o.type = TYPE_MAP[op.type]; any = true; }
      if (any) { if (!createdIds.has(o.id)) touched.add(o.id); } else ignored++;   // set doar pe campuri de fizica etc.
    } else if (op.op === "destroy") {
      if (!allowed.has("scene.delete")) { reject("destroy: lipseste permisiunea scene.delete"); continue; }
      const o = resolve(op.id);
      if (!o) { reject(`destroy: obiect inexistent „${String(op.id).slice(0, 20)}”`); continue; }
      if (o.locked) { reject(`destroy: „${o.name ?? o.type}” e blocat (Locked)`); continue; }
      byId.delete(o.id);
      objects.splice(objects.findIndex(x => x.id === o.id), 1);
      if (createdIds.has(o.id)) { createdIds.delete(o.id); created--; } else { deleted++; touched.delete(o.id); }
    } else {
      ignored++;                                     // world / material / altele: nu sunt editari de scena
    }
  }
  modified = [...touched].filter(id => byId.has(id)).length;
  return { scene: { ...scene, objects }, created, modified, deleted, ignored, rejected, truncated: ops.length > MAX_PLUGIN_OPS };
}

export function summarizeResult(r: Pick<PluginResult, "created" | "modified" | "deleted" | "rejected" | "truncated">): string {
  const parts = [`${r.created} created`, `${r.modified} modified`, `${r.deleted} deleted`];
  let s = parts.join(", ");
  if (r.rejected.length) s += ` · ${r.rejected.length} refused`;
  if (r.truncated) s += ` · stopped at ${MAX_PLUGIN_OPS} operations`;
  return s;
}
