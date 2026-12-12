// Copy / Paste / Duplicate pentru obiectele din scena. Modul PUR (testat in clipboard.test.mts).
import type { Scene, SceneObj } from "./sceneShared";

const MAX_OBJECTS = 1000; // ca backend scene_validation.MAX_SCENE_OBJECTS

export function copyObjects(scene: Scene, ids: string[]): SceneObj[] {
  const wanted = new Set(ids);
  return scene.objects.filter(o => wanted.has(o.id)).map(o => JSON.parse(JSON.stringify(o)) as SceneObj);
}

export function pasteObjects(scene: Scene, clip: SceneObj[], makeId: () => string): { scene: Scene; ids: string[] } {
  const room = Math.max(0, MAX_OBJECTS - scene.objects.length);
  const folders = new Set((scene.folders ?? []).map(f => f.id));
  const copies = clip.slice(0, room).map(o => {
    const c = JSON.parse(JSON.stringify(o)) as SceneObj;
    c.id = makeId();
    c.x += 1;
    c.z += 1;
    delete c.initial; // un singur spawn initial
    if (c.folderId && !folders.has(c.folderId)) delete c.folderId;
    return c;
  });
  if (copies.length === 0) return { scene, ids: [] };
  const newId = new Map(copies.map((c, i) => [clip[i].id, c.id]));
  copies.forEach(c => { if (c.parentId && newId.has(c.parentId)) c.parentId = newId.get(c.parentId); });
  // Un grup copiat INTREG devine un grup nou, ca sa nu se lipeasca de original.
  const added: NonNullable<Scene["folders"]> = [];
  const copied = new Set(clip.slice(0, room).map(o => o.id));
  for (const f of scene.folders ?? []) {
    const members = scene.objects.filter(o => o.folderId === f.id);
    if (!f.id.startsWith("grp_") || !members.length || !members.every(o => copied.has(o.id))) continue;
    const id = `grp_${makeId()}`;
    added.push({ ...f, id });
    copies.forEach(c => { if (c.folderId === f.id) c.folderId = id; });
  }
  return {
    scene: { ...scene, objects: [...scene.objects, ...copies], ...(added.length ? { folders: [...(scene.folders ?? []), ...added] } : {}) },
    ids: copies.map(c => c.id),
  };
}
