// node --experimental-strip-types --test src/studio/characterConfig.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { cleanConfig, patchGlobal, setPartColor, toggleHidden, addAccessory, updateAccessory, removeAccessory, effectiveParts, frontView, totalScale, MAX_ACCESSORIES } from "./characterConfig.ts";

const part = (id: string, type: string, parent: string | null, o: any = {}) => ({ id, name: id, type, parent, x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1, color: "#ff0000", material: "matte", opacity: 1, visible: true, ...o });
const model = [part("root", "group", null), part("torso", "cube", "root", { y: 1, sx: 0.6, sy: 0.8 }), part("head", "sphere", "root", { y: 1.8, sx: 0.4, sy: 0.4 })];
const acc = (id: string, o: any = {}) => ({ id, type: "cube" as const, parent: "head", x: 0, y: 0.3, z: 0, sx: 0.5, sy: 0.2, sz: 0.5, color: "#00ff00", ...o });

test("implicitele dispar: config gol = {}", () => {
  assert.deepEqual(cleanConfig({ scale: 1, sx: 1, colors: {}, hidden: [], accessories: [] }), {});
  assert.deepEqual(patchGlobal({}, { scale: 1 }), {});
  assert.deepEqual(patchGlobal({ scale: 2 }, { scale: 1 }), {}, "revenirea la 1 sterge cheia");
});

test("patchGlobal: clamp la limite, rotunjire; totalScale compune scala generala cu proportiile", () => {
  const c = patchGlobal({}, { scale: 99, sx: 0.1, sy: 1.456 });
  assert.deepEqual(c, { scale: 2.5, sx: 0.5, sy: 1.46 });
  assert.deepEqual(totalScale({ scale: 2, sx: 1.5 }), { x: 3, y: 2, z: 2 });
});

test("culori / piese ascunse: set, suprascriere, revenire; nu muta originalul", () => {
  const a = setPartColor({}, "torso", "#ABCDEF");
  assert.deepEqual(a.colors, { torso: "#abcdef" });
  assert.deepEqual(setPartColor(a, "torso", null), {});
  const h = toggleHidden({}, "head");
  assert.deepEqual(h.hidden, ["head"]);
  assert.deepEqual(toggleHidden(h, "head"), {});
  assert.deepEqual(a, { colors: { torso: "#abcdef" } });
});

test("accesorii: limita, id duplicat, clamp, culoare invalida, update/remove", () => {
  let c = addAccessory({}, acc("hat", { x: 99, sx: 0, color: "nope" }));
  const hat = c.accessories![0];
  assert.deepEqual([hat.x, hat.sx, hat.color], [3, 0.05, "#cccccc"]);
  assert.equal(addAccessory(c, acc("hat")), c, "id duplicat refuzat");
  for (let i = 0; i < 20; i++) c = addAccessory(c, acc("a" + i));
  assert.equal(c.accessories!.length, MAX_ACCESSORIES);
  assert.equal(updateAccessory(c, "hat", { y: 1.234, id: "hack" } as any).accessories![0].id, "hat");
  assert.equal(updateAccessory(c, "hat", { y: 1.234 }).accessories![0].y, 1.23);
  assert.equal(removeAccessory(c, "hat").accessories!.some(a => a.id === "hat"), false);
  assert.deepEqual(removeAccessory(addAccessory({}, acc("x")), "x"), {});
});

test("effectiveParts: culori + ascundere + accesorii ca piese; parinte inexistent => radacina; originalul neschimbat", () => {
  const cfg = { colors: { torso: "#0000ff" }, hidden: ["head"], accessories: [acc("hat"), acc("tail", { parent: "ghost", type: "cone" })] };
  const eff = effectiveParts(model, cfg);
  assert.equal(eff.find(p => p.id === "torso").color, "#0000ff");
  assert.equal(eff.find(p => p.id === "head").visible, false);
  assert.equal(model[1].color, "#ff0000");
  const hat = eff.find(p => p.id === "acc_hat"), tail = eff.find(p => p.id === "acc_tail");
  assert.equal(hat.parent, "head"); assert.equal(tail.parent, "root", "parinte inexistent");
  assert.deepEqual([hat.type, hat.color, hat.visible, hat.material], ["cube", "#00ff00", true, "matte"]);
  assert.equal(effectiveParts(model, null).length, 3);
});

test("frontView: pozitii pe lantul de parinti, scala globala, piese ascunse lipsesc, accesoriile sunt marcate", () => {
  const v = frontView(model, {});
  assert.deepEqual(v.items.map(i => i.id), ["torso", "head"]);
  const torso = v.items[0];
  assert.deepEqual([torso.cx, torso.cy, torso.w, torso.h], [0, 1, 0.6, 0.8]);
  const big = frontView(model, { scale: 2 });
  assert.deepEqual([big.items[0].cy, big.items[0].w], [2, 1.2], "scala generala se aplica");
  const wide = frontView(model, { sx: 2 });
  assert.equal(wide.items[0].w, 1.2); assert.equal(wide.items[0].h, 0.8, "proportiile pe o singura axa");
  assert.deepEqual(frontView(model, { hidden: ["head"] }).items.map(i => i.id), ["torso"]);
  assert.deepEqual(frontView(model, { hidden: ["root"] }).items, [], "grup ascuns => copiii dispar");
  const withAcc = frontView(model, { accessories: [acc("hat")] });
  const hat = withAcc.items.find(i => i.accessory)!;
  // pozitia/marimea unui accesoriu sunt relative la piesa-parinte si se scaleaza cu ea (ca in three.js): capul are scala 0.4,
  // deci offset-ul 0.3 devine 0.12 si latimea 0.5 devine 0.2
  assert.ok(hat && Math.abs(hat.cy - (1.8 + 0.3 * 0.4)) < 1e-9 && Math.abs(hat.w - 0.5 * 0.4) < 1e-9, "accesoriul sta pe cap, in spatiul scalat al parintelui");
  assert.ok(withAcc.maxY >= hat.cy);
  const nested = [part("root", "group", null, { y: 1 }), part("arm", "cube", "root", { y: 0.5 })];
  assert.equal(frontView(nested, {}).items[0].cy, 1.5);
});
