import test from "node:test";
import assert from "node:assert/strict";
import { chooseButton } from "./dialogChoice.ts";

const restore = [{ text: "Sterge", style: "destructive" as const }, { text: "Restaureaza" }];
const leave = [{ text: "Ramai", style: "cancel" as const }, { text: "Iesi", style: "destructive" as const }];

test("actiunea sigura e intrebata prima", () => {
  assert.equal(chooseButton("m", restore, () => true)?.text, "Restaureaza");
});
test("refuz total: cancel, sau actiunea sigura daca nu exista cancel", () => {
  assert.equal(chooseButton("m", leave, () => false)?.text, "Ramai");
  assert.equal(chooseButton("m", restore, () => false)?.text, "Restaureaza");
});
test("stergerea cere confirmare explicita", () => {
  assert.equal(chooseButton("m", restore, q => q.endsWith("Sterge"))?.text, "Sterge");
});
