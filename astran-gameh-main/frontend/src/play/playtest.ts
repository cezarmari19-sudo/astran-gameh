// frontend/src/play/playtest.ts
// Playtest din Studio: rulam jocul REAL (app/play) pe un SNAPSHOT al editorului - scena si scripturile nesalvate -, fara sa
// atingem proiectul salvat si fara sa inregistram o sesiune pe server. Modul PUR (fara React / three.js), testat in
// playtest.test.mts.
//
// Izolare: createDraft face o copie profunda (JSON) a scenei si a fisierelor. Play-ul citeste doar copia; orice modificare
// facuta in timpul testului ramane in copie si dispare la Stop, iar editorul nu poate fi modificat de la runtime.
import type { Scene, SceneObj } from "@/src/studio/sceneShared";
import type { ProjectFile } from "@/src/studio/projectTree";

export type PlaytestOptions = {
  server: boolean;  // ruleaza scripturile marcate Server (pe backend, in sandbox)
  client: boolean;  // ruleaza scripturile marcate Client (local, in sandbox-ul WebView)
  run?: boolean;    // "Run": fara personaj, camera libera (inspectezi lumea in timp ce ruleaza)
};
export const DEFAULT_PLAYTEST_OPTIONS: PlaytestOptions = { server: true, client: true };

export type PlaytestDraft = {
  gameId: string;
  scene: Scene;
  files: ProjectFile[];
  options: PlaytestOptions;
  startAt?: { x: number; y: number; z: number }; // "Play From Selected": jucatorul porneste aici, nu la spawn
};

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

export function createDraft(input: {
  gameId: string; scene: Scene; files: readonly ProjectFile[]; options?: Partial<PlaytestOptions>; startAt?: { x: number; y: number; z: number };
}): PlaytestDraft {
  return {
    gameId: input.gameId,
    scene: clone(input.scene),
    files: clone(input.files as ProjectFile[]),
    options: { ...DEFAULT_PLAYTEST_OPTIONS, ...(input.options ?? {}) },
    ...(input.startAt ? { startAt: { x: input.startAt.x, y: input.startAt.y, z: input.startAt.z } } : {}),
  };
}

// Punctul de start pentru "Play From Selected": pozitia obiectului (jucatorul e pus pe sol / pe varful lui de Play).
export function startPointFromObject(o: Pick<SceneObj, "x" | "y" | "z">): { x: number; y: number; z: number } {
  return { x: o.x, y: o.y, z: o.z };
}

// Corpul cererii POST /sandbox/run pentru scripturile Server ale draftului (cu scena nesalvata)
export function draftRunBody(d: PlaytestDraft) {
  return {
    files: d.files.map(f => ({ path: f.path, source: f.source, target: f.target ?? "server" })),
    scene: d.scene,
  };
}

// ---- draftul curent (in memorie; nu se salveaza nicaieri) ----
const drafts = new Map<string, PlaytestDraft>();
export const putDraft = (d: PlaytestDraft) => { drafts.set(d.gameId, d); };
export const getDraft = (gameId: string): PlaytestDraft | null => drafts.get(gameId) ?? null;
export const clearDraft = (gameId: string) => { drafts.delete(gameId); };
