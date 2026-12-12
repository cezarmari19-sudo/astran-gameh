// node --experimental-strip-types --test src/play/playtest.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { createDraft, startPointFromObject, draftRunBody, putDraft, getDraft, clearDraft, DEFAULT_PLAYTEST_OPTIONS } from "./playtest.ts";

const mkScene = (): any => ({ objects: [{ id: "a", type: "cube", x: 1, y: 2, z: 3, color: "#fff", scale: 1 }], sky: "#000", ground: "#111", terrain: { res: 4, size: 16, heights: [0], paint: [0] } });
const mkFiles = (): any[] => [{ path: "main.lua", source: "print(1)", target: "server" }, { path: "client/hud.lua", source: "print(2)", target: "client" }, { path: "lib.lua", source: "return 1" }];
let scene = mkScene(), files = mkFiles();
const reset = () => { scene = mkScene(); files = mkFiles(); };

test("izolare: draftul e o copie profunda, in ambele sensuri", () => {
  reset();
  const d = createDraft({ gameId: "g1", scene, files });
  d.scene.objects[0].x = 999; d.scene.terrain!.heights[0] = 50; d.files[0].source = "HACK";
  assert.equal(scene.objects[0].x, 1, "modificarile din test nu ajung in scena editorului");
  assert.equal(scene.terrain.heights[0], 0);
  assert.equal(files[0].source, "print(1)", "...nici in proiect");
  scene.objects[0].y = -5; files[1].source = "CHANGED";
  assert.equal(d.scene.objects[0].y, 2, "iar editarea ulterioara nu schimba testul in curs");
  assert.equal(d.files[1].source, "print(2)");
});

test("optiuni implicite (server+client), suprascriere partiala si start din obiect", () => {
  reset();
  assert.deepEqual(createDraft({ gameId: "g", scene, files }).options, DEFAULT_PLAYTEST_OPTIONS);
  assert.deepEqual(createDraft({ gameId: "g", scene, files, options: { client: false } }).options, { server: true, client: false });
  const s = startPointFromObject(scene.objects[0]);
  assert.deepEqual(s, { x: 1, y: 2, z: 3 });
  const d = createDraft({ gameId: "g", scene, files, startAt: s });
  s.x = 77; assert.equal(d.startAt!.x, 1);
  assert.equal("startAt" in createDraft({ gameId: "g", scene, files }), false);
});

test("draftRunBody: toate fisierele cu tinta (implicit server) + scena nesalvata", () => {
  reset();
  const b = draftRunBody(createDraft({ gameId: "g", scene, files }));
  assert.deepEqual(b.files.map(f => [f.path, f.target]), [["main.lua", "server"], ["client/hud.lua", "client"], ["lib.lua", "server"]]);
  assert.equal(b.scene.objects.length, 1);
});

test("store: put / get / clear pe gameId", () => {
  reset();
  assert.equal(getDraft("zzz"), null);
  const d = createDraft({ gameId: "zzz", scene, files });
  putDraft(d);
  assert.equal(getDraft("zzz"), d);
  clearDraft("zzz");
  assert.equal(getDraft("zzz"), null);
});
