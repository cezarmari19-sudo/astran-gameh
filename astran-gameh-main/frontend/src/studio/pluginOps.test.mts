// node --experimental-strip-types --test src/studio/pluginOps.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { applyPluginOps, pluginSceneSnapshot, summarizeResult, MAX_PLUGIN_OPS, MAX_PLUGIN_CREATES, SCENE_OBJECT_LIMIT } from "./pluginOps.ts";

const obj = (id: string, extra: any = {}) => ({ id, type: "cube", x: 0, y: 0, z: 0, color: "#ffffff", scale: 1, ...extra });
const scene = () => ({ objects: [obj("a"), obj("b", { locked: true, name: "Door" }), obj("c")], sky: "#000", ground: "#111", terrain: { res: 4 } });
let n = 0; const newId = () => `new${++n}`;
const ALL = ["scene.create", "scene.modify", "scene.delete"] as const;

test("create: forme mapate, valori limitate, culoare/nume curatate; scena originala neschimbata; restul scenei pastrat", () => {
  const s = scene();
  const r = applyPluginOps(s, [
    { op: "create", id: "s1", type: "cube", x: 1e9, y: 2, z: -5, color: "#FF0000", scale: 9999, name: "Wall\u0000X" },
    { op: "create", id: "s2", type: "pyramid", color: "javascript:1", scale: -3 },
  ], ALL, newId);
  assert.equal(r.created, 2);
  const [c1, c2] = r.scene.objects.slice(3) as any[];
  assert.deepEqual([c1.x, c1.scale, c1.color, c1.name, c1.type], [2000, 200, "#ff0000", "WallX", "cube"]);
  assert.deepEqual([c2.type, c2.color, c2.scale], ["cone", "#a3a3a3", 0.05]);
  assert.equal(s.objects.length, 3, "originalul neschimbat");
  assert.deepEqual((r.scene as any).terrain, { res: 4 }, "campurile scenei raman");
});

test("fara permisiune nu se aplica nimic: fiecare tip de op e refuzat cu motiv", () => {
  const r = applyPluginOps(scene(), [{ op: "create", type: "cube" }, { op: "set", id: "a", x: 5 }, { op: "destroy", id: "c" }], [], newId);
  assert.deepEqual([r.created, r.modified, r.deleted], [0, 0, 0]);
  assert.equal(r.rejected.length, 3);
  assert.deepEqual(r.scene.objects.map(o => o.id), ["a", "b", "c"]);
  const onlyCreate = applyPluginOps(scene(), [{ op: "create", type: "cube" }, { op: "destroy", id: "a" }], ["scene.create"], newId);
  assert.equal(onlyCreate.created, 1); assert.equal(onlyCreate.deleted, 0);
});

test("set: pe obiecte existente si pe cele create de plugin; camp necunoscut/fizica ignorat; obiect blocat refuzat", () => {
  const r = applyPluginOps(scene(), [
    { op: "create", id: "s1", type: "sphere", x: 1 },
    { op: "set", id: "s1", x: 7, color: "#00FF00" },            // pe obiectul creat in aceeasi rulare
    { op: "set", id: "a", y: 3, scale: 2, type: "cylinder" },
    { op: "set", id: "a", vx: 4, anchored: false },              // doar fizica: nu e editare de scena
    { op: "set", id: "b", x: 99 },                               // Locked
    { op: "set", id: "ghost", x: 1 },
  ], ALL, newId);
  const created: any = r.scene.objects[3], a: any = r.scene.objects[0], b: any = r.scene.objects[1];
  assert.deepEqual([created.x, created.color], [7, "#00ff00"]);
  assert.deepEqual([a.y, a.scale, a.type], [3, 2, "cylinder"]);
  assert.equal(b.x, 0);
  assert.deepEqual([r.created, r.modified, r.ignored], [1, 1, 1]);
  assert.equal(r.rejected.length, 2);
  assert.ok(r.rejected.some(m => m.includes("Door")) && r.rejected.some(m => m.includes("inexistent")));
});

test("destroy: sterge existente, anuleaza create-uri proprii, refuza blocate; tipuri model/spawn nu-si schimba forma", () => {
  const s: any = { objects: [obj("a"), obj("m", { type: "model" }), obj("l", { locked: true })] };
  const r = applyPluginOps(s, [
    { op: "create", id: "s1", type: "cube" }, { op: "destroy", id: "s1" },
    { op: "destroy", id: "a" }, { op: "destroy", id: "l" }, { op: "set", id: "m", type: "sphere", x: 1 },
  ], ALL, newId);
  assert.deepEqual(r.scene.objects.map(o => o.id), ["m", "l"]);
  assert.deepEqual([r.created, r.deleted], [0, 1], "create+destroy in aceeasi rulare nu se numara");
  assert.equal((r.scene.objects[0] as any).type, "model");
  assert.equal(r.rejected.length, 1);
});

test("limite: operatii / obiecte create / scena plina; ops straine ignorate; op-uri malformate nu crapa", () => {
  const many = Array.from({ length: MAX_PLUGIN_OPS + 50 }, () => ({ op: "create", type: "cube" }));
  const r = applyPluginOps({ objects: [] }, many, ALL, newId);
  assert.equal(r.created, MAX_PLUGIN_CREATES);
  assert.equal(r.truncated, true);
  assert.ok(r.rejected.length > 0 && r.rejected.length <= 20);
  const full = { objects: Array.from({ length: SCENE_OBJECT_LIMIT }, (_, i) => obj("o" + i)) };
  assert.equal(applyPluginOps(full, [{ op: "create", type: "cube" }], ALL, newId).created, 0);
  const weird = applyPluginOps(scene(), [null as any, 5 as any, { op: "world", gravity: 1 }, { op: "material" }, { op: "create", type: "script" }, { op: "set" } as any], ALL, newId);
  assert.deepEqual([weird.created, weird.modified, weird.deleted], [0, 0, 0]);
  assert.equal(weird.ignored, 4);
  assert.equal(weird.rejected.length, 2);
});

test("pluginSceneSnapshot: Selected pe selectie, atributele existente pastrate, limita de 16 respectata; originalul neschimbat", () => {
  const attrs: any = {}; for (let i = 0; i < 16; i++) attrs["k" + i] = i;
  const s: any = { objects: [obj("a", { attributes: { hp: 5 } }), obj("b"), obj("full", { attributes: attrs })] };
  const snap = pluginSceneSnapshot(s, ["a", "full"]);
  assert.deepEqual(snap.objects[0].attributes, { hp: 5, Selected: true });
  assert.equal(snap.objects[1].attributes, undefined);
  assert.equal("Selected" in (snap.objects[2].attributes as any), false, "obiectul cu 16 atribute nu primeste unul in plus");
  assert.deepEqual(s.objects[0].attributes, { hp: 5 });
});

test("summarizeResult", () => {
  assert.equal(summarizeResult({ created: 3, modified: 2, deleted: 1, rejected: [], truncated: false }), "3 created, 2 modified, 1 deleted");
  assert.ok(summarizeResult({ created: 0, modified: 0, deleted: 0, rejected: ["x"], truncated: true }).includes("1 refused"));
});
