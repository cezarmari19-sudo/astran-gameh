// Operatiile scripturilor asupra obiectelor facute in Studio. Modul PUR (testat in sceneOps.test.mts).
// Obiectele din Studio au scalare pe axe si rotatie, deci nu pot trece prin calea pieselor create din script.
import type { SceneObj } from "@/src/studio/sceneShared";

export type SceneState = { obj: SceneObj; destroyed: boolean; materialId?: string };
export type SceneOp = {
  op: string; x?: number; y?: number; z?: number; scale?: number; type?: string; color?: string;
  anchored?: boolean; collide?: boolean; material?: string;
};
export type SceneChange = { next: SceneState; physics: boolean; rebuild: boolean; recolor: boolean };

export function patchState(st: SceneState, op: SceneOp): SceneChange {
  const none = { next: st, physics: false, rebuild: false, recolor: false };
  if (op.op === "destroy") return { ...none, next: { ...st, destroyed: true }, physics: true, rebuild: true };
  const revive = op.op === "create"; // Parent = nil si apoi inapoi in workspace
  if (st.destroyed && !revive) return none;
  const obj: SceneObj = { ...st.obj };
  if (op.x !== undefined) obj.x = op.x;
  if (op.y !== undefined) obj.y = op.y;
  if (op.z !== undefined) obj.z = op.z;
  const recolor = op.color !== undefined && !(revive && obj.type === "model");
  if (recolor) obj.color = op.color!;
  let materialId = st.materialId;
  let physics = op.x !== undefined || op.y !== undefined || op.z !== undefined;
  let rebuild = revive;
  if (!revive) {
    // Size din Luau e uniform (vezi prelude.luau), deci inlocuieste scalarea pe axe
    if (op.scale !== undefined) { obj.scale = op.scale; delete obj.sx; delete obj.sy; delete obj.sz; physics = true; }
    if (op.type !== undefined) { obj.type = op.type; delete obj.assetId; physics = true; rebuild = true; }
    if (op.anchored !== undefined) { if (op.anchored) delete obj.anchored; else obj.anchored = false; physics = true; }
    if (op.collide !== undefined) { obj.solid = op.collide; physics = true; }
    if (op.material !== undefined) { materialId = op.material; physics = true; }
  }
  return { next: { obj, destroyed: false, materialId }, physics: physics || revive, rebuild, recolor };
}

// Pozitia din scena e baza obiectului; corpul fizic al unui obiect mobil e in centru.
export const baseY = (centerY: number, o: SceneObj) => centerY - 0.5 * o.scale * (o.sy ?? 1);

// Cutiile fixe care opresc jucatorul: doar obiectele existente, solide si ancorate.
export function sceneBoxes<T>(states: Iterable<SceneState>, box: (o: SceneObj) => T): T[] {
  const out: T[] = [];
  for (const s of states) if (!s.destroyed && s.obj.solid !== false && s.obj.anchored !== false) out.push(box(s.obj));
  return out;
}
