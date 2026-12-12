// Plugin System, faza 1: un plugin REAL (Luau in sandbox-ul real) -> operatii -> editari de scena validate prin permisiuni.
// Verifica forma exacta a operatiilor emise de runtime, nu doar traducatorul pe date inventate.
import test from "node:test";
import assert from "node:assert/strict";
import { createHostPage, runMessage } from "./testHarness.mts";
import { parseSandboxOutput } from "./runtime.ts";
import { applyPluginOps, pluginSceneSnapshot } from "../studio/pluginOps.ts";

const page = createHostPage();
let nextId = 9000;
async function runPlugin(source: string, scene: any) {
  const id = nextId++;
  page.deliver({ ...runMessage({ main: source }, { scene }), id });
  const res = await page.waitFor((m: any) => m.type === "result" && m.id === id);
  return parseSandboxOutput(res.output, res.fatal);
}

const scene: any = { objects: [
  { id: "a", type: "cube", x: 1, y: 0, z: 2, color: "#ffffff", scale: 1, name: "Crate" },
  { id: "b", type: "sphere", x: 5, y: 0, z: 5, color: "#ffffff", scale: 2, name: "Ball" },
  { id: "d", type: "cube", x: 9, y: 0, z: 9, color: "#ffffff", scale: 1, name: "Doomed" },
  { id: "k", type: "cube", x: 3, y: 0, z: 3, color: "#ffffff", scale: 1, name: "Keep", locked: true },
] };
let n = 0; const newId = () => `real${++n}`;
const PLUGIN = `
  for _, p in ipairs(workspace:GetChildren()) do
    if p:GetAttribute("Selected") == true then
      p.Color = Color3.fromRGB(255, 0, 0)
      p.Position = Vector3.new(p.Position.X, 5, p.Position.Z)
    end
  end
  local fence = Instance.new("Part"); fence.Name = "Fence"; fence.Position = Vector3.new(0, 1, 0)
  fence.Color = Color3.fromRGB(0, 0, 255); fence.Parent = workspace
  fence.Position = Vector3.new(10, 1, 0)
  workspace.Gravity = -5
  workspace:FindFirstChild("Doomed"):Destroy()
  workspace:FindFirstChild("Keep").Position = Vector3.new(0, 0, 0)
  print("done")
`;

test("plugin real: selectia vine prin atributul Selected; create/set/destroy se traduc; fizica (world) e ignorata; Locked e respectat", async () => {
  const snap = pluginSceneSnapshot(scene, ["a"]);
  const r = await runPlugin(PLUGIN, snap);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.output.map(o => o.msg), ["done"]);
  const res = applyPluginOps(scene, r.ops as any, ["scene.create", "scene.modify", "scene.delete"], newId);
  const byName = (nm: string) => (res.scene.objects as any[]).find(o => o.name === nm);
  assert.deepEqual([byName("Crate").color, byName("Crate").y], ["#ff0000", 5], "doar obiectul selectat a fost modificat");
  assert.deepEqual([byName("Ball").color, byName("Ball").y], ["#ffffff", 0], "neselectatul ramane neschimbat");
  assert.equal(byName("Doomed"), undefined, "destroy aplicat");
  assert.equal(byName("Keep").x, 3, "obiectul Locked nu se mut");
  const fence = byName("Fence");
  assert.deepEqual([fence.type, fence.color, fence.x, fence.y], ["cube", "#0000ff", 10, 1], "create + set pe obiectul creat");
  assert.deepEqual([res.created, res.modified, res.deleted], [1, 1, 1]);
  assert.equal(res.ignored >= 1, true, "world.Gravity nu e editare de scena");
  assert.ok(res.rejected.some(m => m.includes("Keep") || m.includes("blocat")));
  assert.equal(scene.objects.find((o: any) => o.id === "a").color, "#ffffff", "scena originala nu s-a atins");
});

test("plugin real fara permisiuni: nu se aplica nimic", async () => {
  const r = await runPlugin(PLUGIN, pluginSceneSnapshot(scene, ["a"]));
  const res = applyPluginOps(scene, r.ops as any, [], newId);
  assert.deepEqual([res.created, res.modified, res.deleted], [0, 0, 0]);
  assert.deepEqual(res.scene.objects, scene.objects);
  assert.ok(res.rejected.length >= 3);
});

test("plugin real: o eroare de executie e raportata cu linia, iar scena nu se atinge", async () => {
  const bad = await runPlugin("local x = nil\nprint(x.y)", pluginSceneSnapshot(scene, []));
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /main:2:/);
  const res = applyPluginOps(scene, bad.ops as any, ["scene.create", "scene.modify", "scene.delete"], newId);
  assert.deepEqual([res.created, res.modified, res.deleted], [0, 0, 0]);
});
