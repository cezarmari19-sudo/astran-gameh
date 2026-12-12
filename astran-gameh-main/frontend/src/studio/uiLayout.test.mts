// node --experimental-strip-types --test src/studio/uiLayout.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
  newElement, layoutRect, absoluteRect, addElement, updateElement, removeElement, duplicateElement, reorderElement,
  reparentElement, anchorPreset, initialHidden, applyAction, isShown, UI_MAX_ELEMENTS, descendantIds,
} from "./uiLayout.ts";

const el = (id: string, type: any = "button", patch: any = {}) => ({ ...newElement(type, id), ...patch });

test("layoutRect: ancora = pivot (stanga / centru / dreapta) + offset", () => {
  const e: any = { ax: 0, ay: 0, ox: 10, oy: 20, w: 100, h: 50 };
  assert.deepEqual(layoutRect(e, 800, 400), { x: 10, y: 20, w: 100, h: 50 });
  assert.deepEqual(layoutRect({ ...e, ax: 0.5, ay: 0.5, ox: 0, oy: 0 }, 800, 400), { x: 350, y: 175, w: 100, h: 50 });
  assert.deepEqual(layoutRect({ ...e, ax: 1, ay: 1, ox: -12, oy: -12 }, 800, 400), { x: 688, y: 338, w: 100, h: 50 }); // lipit de colt jos-dreapta, cu margine
  assert.deepEqual(layoutRect({ ...e, fill: true }, 800, 400), { x: 0, y: 0, w: 800, h: 400 });
  assert.equal(layoutRect({ ...e, w: -5 }, 800, 400).w, 0);
});

test("acelasi element, rezolutii diferite: ramane lipit de margine", () => {
  const e = { ...el("b"), ...anchorPreset(2, 2) };
  for (const [W, H] of [[844, 390], [390, 844], [1280, 720]]) {
    const r = layoutRect(e, W, H);
    assert.equal(r.x + r.w, W - 12); assert.equal(r.y + r.h, H - 12);
  }
});

test("absoluteRect: copiii sunt relativi la parinte; lant stricat / ciclu / parinte non-frame => null", () => {
  const frame = el("f", "frame", { ax: 0, ay: 0, ox: 100, oy: 50, w: 300, h: 200 });
  const child = el("c", "button", { parentId: "f", ax: 0, ay: 0, ox: 10, oy: 10, w: 80, h: 40 });
  const r = absoluteRect([frame, child], "c", 800, 400)!;
  assert.deepEqual([r.x, r.y, r.w, r.h], [110, 60, 80, 40]);
  assert.equal(absoluteRect([child], "c", 800, 400), null, "parinte lipsa");
  assert.equal(absoluteRect([{ ...frame, parentId: "c" }, { ...child, type: "frame" }] as any, "c", 800, 400), null, "ciclu");
  assert.equal(absoluteRect([el("t", "text"), { ...child, parentId: "t" }], "c", 800, 400), null, "parintele nu e frame");
  assert.equal(absoluteRect([frame], "ghost", 800, 400), null);
});

test("updateElement: clamp-uri, id/tip neschimbabile, text limitat", () => {
  const els = [el("a")];
  const u = updateElement(els, "a", { ax: 9, w: -3, transparency: 5, fontSize: 1000, text: "x".repeat(999), id: "hack", type: "frame" } as any)[0];
  assert.equal(u.ax, 1); assert.equal(u.w, 0); assert.equal(u.transparency, 1); assert.equal(u.fontSize, 96);
  assert.equal(u.text!.length, 200); assert.equal(u.id, "a"); assert.equal(u.type, "button");
  assert.equal(els[0].ax, 0.5, "originalul ramane neschimbat");
});

test("add / duplicate / reorder respecta limita si ordinea (ultimul = deasupra)", () => {
  let els = [el("a"), el("b"), el("c")];
  els = duplicateElement(els, "b", "b2");
  assert.deepEqual(els.map(e => e.id), ["a", "b", "b2", "c"]);
  assert.equal(els[2].ox, els[1].ox + 12);
  assert.deepEqual(reorderElement(els, "a", 1).map(e => e.id), ["b", "a", "b2", "c"]);
  assert.deepEqual(reorderElement(els, "a", -1).map(e => e.id), ["a", "b", "b2", "c"]);
  assert.equal(addElement(els, el("a")).length, els.length, "id duplicat refuzat");
  const full = Array.from({ length: UI_MAX_ELEMENTS }, (_, i) => el("e" + i));
  assert.equal(addElement(full, el("new")).length, UI_MAX_ELEMENTS);
  assert.equal(duplicateElement(full, "e0", "dup").length, UI_MAX_ELEMENTS);
});

test("removeElement: sterge copiii; butoanele care vizau elementul sters isi pierd actiunea", () => {
  const els: any[] = [el("f", "frame"), el("c", "button", { parentId: "f" }), el("t", "text"), el("b", "button", { action: { kind: "toggle", target: "c" } }), el("r", "button", { action: { kind: "respawn" } })];
  const out = removeElement(els, "f");
  assert.deepEqual(out.map(e => e.id), ["t", "b", "r"]);
  assert.deepEqual(out.find(e => e.id === "b")!.action, { kind: "none" });
  assert.deepEqual(out.find(e => e.id === "r")!.action, { kind: "respawn" });
});

test("reparentElement: doar in frame, fara cicluri; null = ecran", () => {
  const els: any[] = [el("f", "frame"), el("g", "frame", { parentId: "f" }), el("b", "button")];
  assert.equal(reparentElement(els, "b", "f").find(e => e.id === "b")!.parentId, "f");
  assert.equal(reparentElement(els, "f", "g").find(e => e.id === "f")!.parentId, undefined, "frame in descendentul lui: respins");
  assert.equal(reparentElement(els, "f", "f").find(e => e.id === "f")!.parentId, undefined);
  assert.equal(reparentElement(els, "b", "ghost").find(e => e.id === "b")!.parentId, undefined);
  assert.equal(reparentElement(els, "b", "b").find(e => e.id === "b")!.parentId, undefined, "parinte non-frame");
  assert.equal("parentId" in reparentElement(reparentElement(els, "b", "f"), "b", null).find(e => e.id === "b")!, false);
  assert.deepEqual([...descendantIds(els, "f")].sort(), ["f", "g"]);
});

test("actiuni la rulare: show / hide / toggle, parinte ascuns ascunde copiii", () => {
  const els: any[] = [el("menu", "frame", { visible: false }), el("x", "button", { parentId: "menu" }), el("open", "button", { action: { kind: "toggle", target: "menu" } })];
  let hidden = initialHidden(els);
  assert.deepEqual([...hidden], ["menu"]);
  assert.equal(isShown(els, hidden, "x"), false, "copilul unui frame ascuns nu se vede");
  hidden = applyAction(hidden, els[2].action);
  assert.equal(isShown(els, hidden, "x"), true);
  hidden = applyAction(hidden, { kind: "hide", target: "menu" });
  assert.equal(isShown(els, hidden, "menu"), false);
  hidden = applyAction(hidden, { kind: "show", target: "menu" });
  assert.equal(isShown(els, hidden, "menu"), true);
  const same = applyAction(hidden, { kind: "respawn" });
  assert.deepEqual([...same], [...hidden]);
  assert.notEqual(applyAction(hidden, undefined), hidden, "intoarce mereu o copie");
  assert.equal(isShown(els, hidden, "ghost"), false);
});
