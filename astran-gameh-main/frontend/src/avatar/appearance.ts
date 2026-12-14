// Aceeasi constructie de avatar pentru jucatorul local si cei la distanta.
import * as THREE from "three";
import { AvatarBody, defaultBody, buildBodyMeshes, layoutBody } from "./avatarTypes";
import { createObject, applyLocalTransform, applyMaterial, normalizeParts } from "@/src/studio3d/modelTypes";

import { applyClothing } from "./clothing";

export type Appearance = { body?: AvatarBody; items?: { item_id?: string; slot: string; parts?: any[]; texture?: boolean }[] };
const HEAD_SLOTS = ["hair", "hat", "face"];

export function buildAvatar(a?: Appearance): THREE.Group {
  const rig = buildBodyMeshes();
  layoutBody(rig, { ...defaultBody(), ...a?.body });
  const head = rig.group.getObjectByName("head")!;
  // Piesele din Shop sunt relative la ancora slotului: centrul capului sau al trunchiului.
  for (const item of a?.items ?? []) {
    if (item.texture) { if (item.item_id) applyClothing(rig.group, item.slot, item.item_id); continue; }
    try {
      const root = new THREE.Group();
      const parts = normalizeParts(item.parts ?? []);
      const objs = new Map<string, THREE.Object3D>();
      for (const p of parts) {
        const o = createObject(p);
        applyLocalTransform(o, p);
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) applyMaterial(mesh.material as THREE.MeshStandardMaterial, p);
        o.visible = p.visible;
        objs.set(p.id, o);
      }
      for (const p of parts) ((p.parent && objs.get(p.parent)) || root).add(objs.get(p.id)!);
      if (HEAD_SLOTS.includes(item.slot)) head.add(root);
      else { root.position.y = item.slot === "shoes" ? 0 : rig.group.userData.torsoY; rig.group.add(root); }
    } catch (e) { console.log("[avatar] item skipped", e); }
  }
  return rig.group;
}

export function castShadows(o: THREE.Object3D) {
  o.traverse((c: any) => { if (c.isMesh) c.castShadow = true; });
}

export function disposeTree(o: THREE.Object3D) {
  o.traverse((c: any) => { c.geometry?.dispose?.(); c.material?.dispose?.(); });
}
