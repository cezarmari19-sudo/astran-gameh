// Ierarhie intre obiecte (parentId optional). Scena ramane o lista plata, deci jocurile vechi si Play nu se schimba.
import type { Scene, SceneObj } from "./sceneShared";

function isUnder(objects: SceneObj[], id: string, ancestor: string): boolean {
  const byId = new Map(objects.map(o => [o.id, o]));
  const seen = new Set<string>();
  for (let cur = byId.get(id)?.parentId; cur && !seen.has(cur); cur = byId.get(cur)?.parentId) {
    if (cur === ancestor) return true;
    seen.add(cur);
  }
  return false;
}

export function linkTo(s: Scene, parent: string, ids: readonly string[]): Scene {
  if (!s.objects.some(o => o.id === parent)) return s;
  // un stramos al parintelui nu poate deveni copilul lui (ciclu)
  const set = new Set(ids.filter(id => id !== parent && !isUnder(s.objects, parent, id)));
  return { ...s, objects: s.objects.map(o => (set.has(o.id) ? { ...o, parentId: parent } : o)) };
}

export function unlink(s: Scene, ids: readonly string[]): Scene {
  const set = new Set(ids);
  return { ...s, objects: s.objects.map(o => {
    if (!set.has(o.id) || !o.parentId) return o;
    const { parentId: _drop, ...rest } = o;
    return rest;
  }) };
}

// Grupul de mutat = selectia + toti descendentii ei. Obiectele blocate raman pe loc.
export function withDescendants(objects: SceneObj[], group: SceneObj[]): SceneObj[] {
  const ids = new Set(group.map(o => o.id));
  return objects.filter(o => ids.has(o.id) || (!o.locked && group.some(g => isUnder(objects, o.id, g.id))));
}

// Pozitia unui copil dupa rotirea parintelui in jurul unei axe a lumii (unghi in grade, regula mainii drepte).
export function orbit(p: { x: number; y: number; z: number }, c: { x: number; y: number; z: number }, axis: "x" | "y" | "z", deg: number) {
  const [a, b] = ({ x: ["y", "z"], y: ["z", "x"], z: ["x", "y"] } as const)[axis];
  const r = (deg * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
  const da = p[a] - c[a], db = p[b] - c[b];
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const out = { x: p.x, y: p.y, z: p.z };
  out[a] = round(c[a] + da * cos - db * sin);
  out[b] = round(c[b] + da * sin + db * cos);
  return out;
}
