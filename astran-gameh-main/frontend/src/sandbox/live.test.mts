// Testeaza logica LIVE din prelude pe Luau-ul real (WASM-ul actual): step(dt) e apelat din Luau, nu din host-ul C++.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { LUAU_GLUE_JS } from "./luauWasm.ts";
import { PRELUDE_SOURCE } from "./preludeSource.ts";

async function run(script: string, prelude: string, caps: string) {
  const ctx: any = vm.createContext({ console, WebAssembly, TextDecoder, TextEncoder, URL, setTimeout, performance, location: { href: "blob:x" }, navigator: {} });
  ctx.self = ctx;
  vm.runInContext(LUAU_GLUE_JS + "\nself.make = createAstranLuau;", ctx);
  const m = await ctx.make();
  const str = (s: string) => { const n = m.lengthBytesUTF8(s) + 1; const p = m._malloc(n); m.stringToUTF8(s, p, n); return [p, n - 1]; };
  const [b, bl] = str(script), [p, pl] = str(prelude), [c] = str(caps), [e] = str("main");
  return m.UTF8ToString(m._astran_run(b, bl, p, pl, c, e, 2000, 64)).trim().split("\n").map((l: string) => JSON.parse(l));
}

test("live: Heartbeat si task.wait avanseaza pas cu pas", async () => {
  const driver = `local step = (function(...)\n${PRELUDE_SOURCE}\nend)(...)\nstep(0.5) step(0.5) step(0.5)`;
  const out = await run(`
    local p = Instance.new("Part") p.Parent = workspace
    game:GetService("RunService").Heartbeat:Connect(function(dt) p.Position = p.Position + Vector3.new(dt * 2, 0, 0) end)
    task.wait(0.7) print("gata")`, driver, "live");
  assert.deepEqual(out.filter((l: any) => l.type === "error"), []);
  const xs = out.filter((l: any) => l.type === "ops").map((l: any) => l.data.ops.filter((o: any) => o.op === "set").at(-1).x);
  assert.deepEqual(xs, [1, 2, 3]);
  assert.ok(out.findIndex((l: any) => l.msg === "gata") > 0);
});
