#!/bin/sh
# Ruleaza animateBody() REAL (src/avatar/avatarTypes.ts) cu un stub minimal pentru `three` si un rig fals, ca sa verifice ca
# ID-urile valide animeaza corect, iar valorile ostile ("constructor", "__proto__", ...) NU produc NaN. Din frontend/:
#   sh scripts/test-animate-body.sh        (Node >= 22.7; nu are nevoie de node_modules)
# Singura diferenta fata de fisierul real: linia care importa tipul `Look` ca valoare devine `import type` (Babel/Metro o
# tolereaza, node nu) - corpul functiei e identic.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/src/avatar" "$T/src/play"
cp "$ROOT"/src/avatar/*.ts "$T/src/avatar/"; cp "$ROOT/src/play/animIds.ts" "$T/src/play/"
sed -i 's#import { CATEGORIES, DEFAULT_LOOK, Look, resolveItem } from "./avatarCatalog";#import { CATEGORIES, DEFAULT_LOOK, resolveItem } from "./avatarCatalog";\nimport type { Look } from "./avatarCatalog";#' "$T/src/avatar/avatarTypes.ts"
cat > "$T/three.mjs" <<'JS'
export class Object3D {} export class Group extends Object3D {} export class Mesh extends Object3D {}
export class BoxGeometry {} export class MeshStandardMaterial {} export class Color {}
JS
cat > "$T/hooks.mjs" <<JS
export async function resolve(s, c, n) { if (s === "three") return { url: "file://$T/three.mjs", shortCircuit: true }; return n(s, c); }
JS
cat > "$T/register.mjs" <<JS
import { register } from "node:module"; register("file://$T/hooks.mjs");
JS
cat > "$T/animate.test.mts" <<JS
import test from "node:test";
import assert from "node:assert/strict";
import { animateBody } from "$T/src/avatar/avatarTypes.ts";
const rig = () => { const j: any = {}; for (const n of ["legL", "legR", "armL", "armR"]) j[n] = { rotation: { x: 0, z: 0 } };
  return { userData: {} as any, getObjectByName: (n: string) => j[n], j }; };
const run = (anim: unknown, frames = 120) => { const r = rig(); for (let i = 0; i < frames; i++) animateBody(r as any, anim, 1 / 60); return r; };
const finite = (r: any) => Object.values(r.j).every((x: any) => Number.isFinite(x.rotation.x) && Number.isFinite(x.rotation.z)) && Number.isFinite(r.userData.phase);
test("ID-uri valide: animatii distincte, valori finite", () => {
  const p = new Map<string, number>();
  for (const a of ["idle", "walk", "run", "jump", "fall", "land"]) { const r = run(a); assert.ok(finite(r), a); p.set(a, r.j.armL.rotation.x); }
  assert.ok(p.get("jump")! < -2); assert.ok(Math.abs(p.get("idle")!) < 0.1); assert.notEqual(p.get("jump"), p.get("fall"));
});
test("valori ostile: fara NaN, identic cu idle", () => {
  const idle = run("idle");
  for (const bad of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "dance", "", 1, null, {}, [], undefined]) {
    const r = run(bad); assert.ok(finite(r), String(bad)); assert.equal(r.j.armL.rotation.x, idle.j.armL.rotation.x, String(bad));
  }
});
JS
cd "$ROOT" && node --experimental-transform-types --import "$T/register.mjs" --import ./scripts/ts-alias-loader.mjs --test "$T/animate.test.mts"
