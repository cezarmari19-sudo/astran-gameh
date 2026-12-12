// frontend/src/studio/sceneTree.ts
// Logica PURA a Explorer-ului (fara React / three.js), ca sa poata fi testata cu node:test.
// Obiectele raman intr-o lista plata (scene.objects); ierarhia e data de scene.folders + obiect.folderId.
// Toate functiile intorc o Scene noua (nu modifica argumentul), deci merg direct cu setScene() / Undo.
import type { Scene, SceneObj, SceneFolder } from "./sceneShared";

export type ExplorerRow =
  | { kind: "folder"; id: string; name: string; depth: number; expanded: boolean; count: number }
  | { kind: "object"; id: string; obj: SceneObj; depth: number; hasKids?: boolean; expanded?: boolean };

export function objectLabel(o: SceneObj): string {
  const n = o.name?.trim();
  if (n) return n;
  if (o.type === "spawn") return o.spawnKind === "checkpoint" ? "Checkpoint" : "Spawn Point";
  if (o.type === "model") return "Model";
  return o.type;
}

const foldersOf = (s: Scene): SceneFolder[] => s.folders ?? [];

// Folderele valide: un parentId inexistent sau ciclic e tratat ca radacina (nu pierdem nimic din afisare).
function parentOf(s: Scene, f: SceneFolder): string | undefined {
  const all = foldersOf(s);
  if (!f.parentId || f.parentId === f.id || !all.some(x => x.id === f.parentId)) return undefined;
  const seen = new Set([f.id]);
  let cur: string | undefined = f.parentId;
  while (cur) {
    if (seen.has(cur)) return undefined;
    seen.add(cur);
    cur = all.find(x => x.id === cur)?.parentId;
  }
  return f.parentId;
}

function folderOfObject(s: Scene, o: SceneObj): string | undefined {
  return o.folderId && foldersOf(s).some(f => f.id === o.folderId) ? o.folderId : undefined;
}

// ids ale folderului si ale tuturor subfolderelor lui
export function descendantFolderIds(s: Scene, id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of foldersOf(s)) {
      const p = parentOf(s, f);
      if (p && out.has(p) && !out.has(f.id)) { out.add(f.id); grew = true; }
    }
  }
  return out;
}

function countObjects(s: Scene, folderId: string): number {
  const ids = descendantFolderIds(s, folderId);
  return s.objects.filter(o => { const f = folderOfObject(s, o); return !!f && ids.has(f); }).length;
}

export function buildRows(s: Scene, expanded: ReadonlySet<string>, query: string): ExplorerRow[] {
  const q = query.trim().toLowerCase();
  const rows: ExplorerRow[] = [];
  if (q) {
    // cautare: lista plata cu foldere si obiecte care se potrivesc
    for (const f of foldersOf(s)) {
      if (f.name.toLowerCase().includes(q)) rows.push({ kind: "folder", id: f.id, name: f.name, depth: 0, expanded: false, count: countObjects(s, f.id) });
    }
    for (const o of s.objects) {
      if (objectLabel(o).toLowerCase().includes(q) || o.type.toLowerCase().includes(q)) rows.push({ kind: "object", id: o.id, obj: o, depth: 0 });
    }
    return rows;
  }
  const walk = (parent: string | undefined, depth: number) => {
    for (const f of foldersOf(s)) {
      if (parentOf(s, f) !== parent) continue;
      const isOpen = expanded.has(f.id);
      rows.push({ kind: "folder", id: f.id, name: f.name, depth, expanded: isOpen, count: countObjects(s, f.id) });
      if (isOpen) walk(f.id, depth + 1);
    }
    // copiii (parentId) stau sub parinte daca sunt in acelasi folder; sunt deschisi pana apesi sageata ("closed:id")
    const here = s.objects.filter(o => folderOfObject(s, o) === parent);
    const byId = new Map(here.map(o => [o.id, o]));
    const nestedUnder = (o: SceneObj): string | undefined => {
      const seen = new Set([o.id]);
      for (let p = o.parentId; p && byId.has(p); p = byId.get(p)!.parentId) {
        if (seen.has(p)) return undefined; // ciclu: il aratam la radacina, ca sa nu dispara
        seen.add(p);
      }
      return o.parentId && byId.has(o.parentId) ? o.parentId : undefined;
    };
    const walkObj = (o: SceneObj, d: number) => {
      const kids = here.filter(k => nestedUnder(k) === o.id);
      const isOpen = !expanded.has(`closed:${o.id}`);
      rows.push({ kind: "object", id: o.id, obj: o, depth: d, ...(kids.length ? { hasKids: true, expanded: isOpen } : {}) });
      if (isOpen) kids.forEach(k => walkObj(k, d + 1));
    };
    here.filter(o => !nestedUnder(o)).forEach(o => walkObj(o, depth));
  };
  walk(undefined, 0);
  return rows;
}

// ---------- mutatii ----------
export function addFolder(s: Scene, id: string, name: string, parentId?: string): Scene {
  if (foldersOf(s).some(f => f.id === id)) return s;
  const parent = parentId && foldersOf(s).some(f => f.id === parentId) ? parentId : undefined;
  const folder: SceneFolder = { id, name: name.trim().slice(0, 64) || "Folder", ...(parent ? { parentId: parent } : {}) };
  return { ...s, folders: [...foldersOf(s), folder] };
}

export function renameFolder(s: Scene, id: string, name: string): Scene {
  const n = name.trim().slice(0, 64);
  if (!n) return s;
  return { ...s, folders: foldersOf(s).map(f => (f.id === id ? { ...f, name: n } : f)) };
}

export function renameObject(s: Scene, id: string, name: string): Scene {
  const n = name.trim().slice(0, 64);
  return { ...s, objects: s.objects.map(o => {
    if (o.id !== id) return o;
    if (!n) { const { name: _drop, ...rest } = o; return rest as SceneObj; } // nume gol = revine la numele implicit
    return { ...o, name: n };
  }) };
}

// Muta obiectele intr-un folder (sau in radacina cu null). Un folder inexistent e ignorat.
export function moveObjects(s: Scene, ids: readonly string[], folderId: string | null): Scene {
  if (folderId !== null && !foldersOf(s).some(f => f.id === folderId)) return s;
  const set = new Set(ids);
  return { ...s, objects: s.objects.map(o => {
    if (!set.has(o.id)) return o;
    if (folderId === null) { const { folderId: _drop, ...rest } = o; return rest as SceneObj; }
    return { ...o, folderId };
  }) };
}

// Muta un folder sub alt folder (sau in radacina). Respinge mutarea in el insusi sau intr-un descendent (ciclu).
export function moveFolder(s: Scene, id: string, parentId: string | null): Scene {
  if (parentId !== null) {
    if (!foldersOf(s).some(f => f.id === parentId)) return s;
    if (descendantFolderIds(s, id).has(parentId)) return s;
  }
  return { ...s, folders: foldersOf(s).map(f => {
    if (f.id !== id) return f;
    if (parentId === null) { const { parentId: _drop, ...rest } = f; return rest; }
    return { ...f, parentId };
  }) };
}

// Sterge folderul, dar NU continutul: subfolderele si obiectele urca la parintele folderului sters.
export function deleteFolder(s: Scene, id: string): Scene {
  const target = foldersOf(s).find(f => f.id === id);
  if (!target) return s;
  const up = parentOf(s, target);
  const folders = foldersOf(s).filter(f => f.id !== id).map(f => {
    if (f.parentId !== id) return f;
    if (up) return { ...f, parentId: up };
    const { parentId: _drop, ...rest } = f; return rest;
  });
  const objects = s.objects.map(o => {
    if (o.folderId !== id) return o;
    if (up) return { ...o, folderId: up };
    const { folderId: _drop, ...rest } = o; return rest as SceneObj;
  });
  return { ...s, folders, objects };
}

export function setLocked(s: Scene, ids: readonly string[], locked: boolean): Scene {
  const set = new Set(ids);
  return { ...s, objects: s.objects.map(o => {
    if (!set.has(o.id)) return o;
    if (!locked) { const { locked: _drop, ...rest } = o; return rest as SceneObj; }
    return { ...o, locked: true };
  }) };
}

// Reordonare: schimba obiectul cu vecinul lui din ACELASI folder (dir = -1 sus, +1 jos).
export function reorderObject(s: Scene, id: string, dir: -1 | 1): Scene {
  const idx = s.objects.findIndex(o => o.id === id);
  if (idx < 0) return s;
  const grp = folderOfObject(s, s.objects[idx]);
  let j = idx + dir;
  while (j >= 0 && j < s.objects.length && folderOfObject(s, s.objects[j]) !== grp) j += dir;
  if (j < 0 || j >= s.objects.length) return s;
  const objects = s.objects.slice();
  [objects[idx], objects[j]] = [objects[j], objects[idx]];
  return { ...s, objects };
}

// folderele in care trebuie deschis arborele ca sa se vada obiectul selectat in Explorer
export function ancestorFolderIds(s: Scene, objectId: string): string[] {
  const o = s.objects.find(x => x.id === objectId);
  const out: string[] = [];
  let cur = o ? folderOfObject(s, o) : undefined;
  while (cur && !out.includes(cur)) {
    out.push(cur);
    const f = foldersOf(s).find(x => x.id === cur);
    cur = f ? parentOf(s, f) : undefined;
  }
  return out;
}

// ---------- grupuri (un grup = un folder cu obiecte; formatul scenei nu se schimba) ----------
export function groupObjects(s: Scene, ids: string[], folderId: string): Scene {
  const picked = s.objects.filter(o => ids.includes(o.id));
  if (!picked.length || foldersOf(s).some(f => f.id === folderId)) return s;
  // Daca toate sunt in acelasi folder, grupul ramane inauntrul lui.
  const parent = picked.every(o => o.folderId === picked[0].folderId) ? folderOfObject(s, picked[0]) : undefined;
  return {
    ...s,
    folders: [...foldersOf(s), { id: folderId, name: "Group", ...(parent ? { parentId: parent } : {}) }],
    objects: s.objects.map(o => (ids.includes(o.id) ? { ...o, folderId } : o)),
  };
}

export function ungroupFolder(s: Scene, id: string): Scene {
  const folder = foldersOf(s).find(f => f.id === id);
  if (!folder) return s;
  const up = parentOf(s, folder);
  return {
    ...s,
    folders: foldersOf(s).filter(f => f.id !== id).map(f => (f.parentId === id ? { ...f, parentId: up } : f)),
    objects: s.objects.map(o => (o.folderId === id ? { ...o, folderId: up } : o)),
  };
}

export function objectIdsIn(s: Scene, folderId: string): string[] {
  const folders = descendantFolderIds(s, folderId);
  return s.objects.filter(o => !!o.folderId && folders.has(o.folderId)).map(o => o.id);
}

// Click in scena: prima data selecteaza tot grupul, al doilea click doar obiectul.
// Folderele obisnuite (fara prefix grp_) raman doar organizare. Obiectele blocate nu intra in selectie.
export function pickSelection(s: Scene, hitId: string, selIds: string[]): string[] {
  let cur = foldersOf(s).find(f => f.id === s.objects.find(o => o.id === hitId)?.folderId);
  let group: string | undefined;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.id.startsWith("grp_")) group = cur.id; // castiga grupul cel mai din exterior
    const up = cur.parentId;
    cur = foldersOf(s).find(f => f.id === up);
  }
  if (!group) return [hitId];
  const locked = new Set(s.objects.filter(o => o.locked).map(o => o.id));
  const ids = objectIdsIn(s, group).filter(id => !locked.has(id));
  return selIds.includes(hitId) ? [hitId] : ids;
}
