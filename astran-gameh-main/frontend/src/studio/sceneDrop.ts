// Ce se intampla cand tragi ceva peste ceva in Explorer. Modul PUR (testat in sceneDrop.test.mts).
import { linkTo, unlink } from "@/src/studio/objectTree";
import { moveObjects, moveFolder } from "@/src/studio/sceneTree";
import type { Scene } from "./sceneShared";

export type DragItem = { kind: "object"; ids: string[] } | { kind: "folder"; id: string };
export type DropTarget = { kind: "object"; id: string } | { kind: "folder"; id: string } | { kind: "root" };

// obiectele trase + toti copiii lor (un parinte mutat isi ia copiii in acelasi folder)
function withChildren(s: Scene, ids: readonly string[]): string[] {
  const out = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const o of s.objects) if (o.parentId && out.has(o.parentId) && !out.has(o.id)) { out.add(o.id); grew = true; }
  }
  return [...out];
}

export function dropOn(s: Scene, drag: DragItem, target: DropTarget): Scene {
  if (drag.kind === "folder") {
    if (target.kind === "object") return s;
    return moveFolder(s, drag.id, target.kind === "root" ? null : target.id);
  }
  if (target.kind === "object") {
    const parent = s.objects.find(o => o.id === target.id);
    if (!parent || drag.ids.includes(parent.id)) return s;
    const linked = linkTo(s, parent.id, drag.ids);
    const moved = drag.ids.filter(id => linked.objects.find(o => o.id === id)?.parentId === parent.id); // fara cicluri
    if (!moved.length) return s;
    return moveObjects(linked, withChildren(linked, moved), parent.folderId ?? null);
  }
  const folderId = target.kind === "root" ? null : target.id;
  if (folderId && !(s.folders ?? []).some(f => f.id === folderId)) return s;
  // copiii unui parinte tras raman legati de el; doar obiectele trase direct se desprind
  const roots = drag.ids.filter(id => {
    const p = s.objects.find(o => o.id === id)?.parentId;
    return !p || !drag.ids.includes(p);
  });
  return moveObjects(unlink(s, roots), withChildren(s, drag.ids), folderId);
}
