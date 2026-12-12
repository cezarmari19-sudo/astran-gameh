// node --experimental-strip-types --test src/studio/publishCheck.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { checkProject, SCENE_OBJECT_LIMIT } from "./publishCheck.ts";
import { stashCopy, takeCopy, copyTitle } from "./saveAs.ts";

const good = () => ({
  title: "Sky Obby", description: "Jump!", thumbnail: "data:image/jpeg;base64,xx", ageCategory: "under_18",
  scene: { objects: [{ type: "cube" }, { type: "spawn", initial: true }], terrain: null },
  files: [{ path: "main.lua", source: "print('hi')", target: "server" }],
});
const ids = (r: ReturnType<typeof checkProject>) => r.issues.map(i => i.id);

test("joc complet: se poate publica, singura observatie e nota despre scripturi", () => {
  const r = checkProject(good());
  assert.equal(r.canPublish, true);
  assert.deepEqual(ids(r), ["scripts-unchecked"]);
  assert.equal(r.issues[0].severity, "info");
});

test("erori care BLOCHEAZA publicarea: fara nume, fara varsta, gol, prea multe obiecte, lipseste main.lua", () => {
  const e = (patch: any, id: string) => { const r = checkProject({ ...good(), ...patch }); assert.ok(ids(r).includes(id), id); assert.equal(r.canPublish, false, id); };
  e({ title: "   " }, "title-empty");
  e({ ageCategory: null }, "age-missing");
  e({ scene: { objects: [] }, files: [] }, "empty-game");
  e({ scene: { objects: Array.from({ length: SCENE_OBJECT_LIMIT + 1 }, () => ({ type: "cube" })) } }, "too-many-objects");
  e({ files: [{ path: "game.lua", source: "x=1", target: "server" }] }, "no-main");
  e({ files: [{ path: "game.lua", source: "x=1" }] }, "no-main");            // tinta implicita = server
});

test("avertismente care NU blocheaza: descriere, icon, fara spawn, spawn-uri initiale multiple, teren mic, script gol, modele lipsa", () => {
  const r = checkProject({
    ...good(), description: "", thumbnail: null, missingAssets: 2,
    scene: { objects: [{ type: "spawn", initial: true }, { type: "spawn", initial: true }], terrain: { size: 40 } },
    files: [{ path: "main.lua", source: "  ", target: "server" }],
  });
  assert.equal(r.canPublish, true);
  for (const id of ["desc-empty", "thumb-missing", "multi-initial", "small-terrain", "empty-script:main.lua", "missing-assets"]) assert.ok(ids(r).includes(id), id);
  const none = checkProject({ ...good(), scene: { objects: [{ type: "cube" }] } });
  assert.ok(ids(none).includes("no-spawn"));
  assert.equal(checkProject({ ...good(), title: "ab" }).issues.some(i => i.id === "title-short"), true);
});

test("fisiere client nu cer main.lua; checkpoint-urile nu conteaza ca spawn; erorile sunt primele", () => {
  const r = checkProject({ ...good(), files: [{ path: "hud.lua", source: "x=1", target: "client" }], scene: { objects: [{ type: "spawn", spawnKind: "checkpoint" }] } });
  assert.equal(ids(r).includes("no-main"), false);
  assert.ok(ids(r).includes("no-spawn"));
  const mixed = checkProject({ ...good(), title: "", description: "" });
  assert.deepEqual(mixed.issues.map(i => i.severity).slice(0, 2), ["error", "warning"]);
  assert.equal(mixed.errors, 1);
});

test("Save As: copie profunda, o singura folosire, titlu '(copy)' fara dublare", () => {
  const scene = { objects: [{ id: "a", x: 1 }] };
  stashCopy({ title: "Obby", description: "d", category: "adventure", subgenre: "", ageCategory: "under_18", scene, files: [{ path: "main.lua" }], folders: [], assetIds: ["i1"], maxPlayers: "20" });
  scene.objects[0].x = 99;
  const c = takeCopy()!;
  assert.equal((c.scene as any).objects[0].x, 1, "originalul nu se strecoara in copie");
  assert.equal(takeCopy(), null, "se consuma o singura data");
  assert.equal(copyTitle("Obby"), "Obby (copy)");
  assert.equal(copyTitle("Obby (copy)"), "Obby (copy)");
  assert.equal(copyTitle("   "), "Game (copy)");
  assert.ok(copyTitle("x".repeat(100)).length <= 60 && copyTitle("x".repeat(100)).endsWith("(copy)"));
});
