// frontend/src/studio/scriptDiagnostics.ts
// Output-ul unei rulari (consola) + erorile marcate pe linie in editor. Modul PUR, testat cu formatele REALE din runtime.
// Formatul erorilor Luau din sandbox: "main:3: attempt to index nil with 'x'" (nume script fara extensie : linie : mesaj),
// iar nivelurile de output sunt "print" si "warn" (vezi runtime.test.mts).
export type OutputKind = "log" | "warn" | "error";
export type OutputFilter = "all" | OutputKind;
export type OutputLine = { kind: OutputKind; text: string; path?: string; line?: number };
export type ScriptDiagnostic = { line: number; message: string; severity: "error" | "warning" };

const SCRIPT_EXT = /\.(luau?)$/;

// "lib/util" -> "lib/util.lua" (sau .luau / numele exact), cautat printre fisierele proiectului
export function resolveScriptPath(name: string, paths: readonly string[]): string | undefined {
  if (paths.includes(name)) return name;
  for (const ext of [".lua", ".luau"]) if (paths.includes(name + ext)) return name + ext;
  return paths.find(p => p.replace(SCRIPT_EXT, "") === name);
}

const TAG = /^\[(?:server|client)\]\s+/;
const LOC = /^([A-Za-z0-9_\-/.]+):(\d+):(?:\d+:)?\s*(.*)$/;
const LOC_STRING = /^\[string "([^"]+)"\]:(\d+):\s*(.*)$/;

export function parseErrorLocation(text: string, paths: readonly string[]): { path: string; line: number; message: string } | null {
  const body = text.replace(TAG, "").split("\n")[0];
  const m = LOC.exec(body) ?? LOC_STRING.exec(body);
  if (!m) return null;
  const path = resolveScriptPath(m[1], paths);
  const line = Number(m[2]);
  if (!path || !Number.isInteger(line) || line < 1) return null;
  return { path, line, message: m[3] };
}

export function toOutputLines(
  r: { output?: { level?: string; msg?: string }[]; errors?: string[]; truncated?: boolean } | undefined,
  tag: string,
  paths: readonly string[],
): OutputLine[] {
  const lines: OutputLine[] = [];
  for (const o of r?.output ?? []) {
    const kind: OutputKind = o?.level === "warn" ? "warn" : o?.level === "error" ? "error" : "log";
    lines.push({ kind, text: tag + String(o?.msg ?? "") });
  }
  for (const e of r?.errors ?? []) {
    const loc = parseErrorLocation(String(e), paths);
    lines.push({ kind: "error", text: tag + String(e), ...(loc ? { path: loc.path, line: loc.line } : {}) });
  }
  if (r?.truncated) lines.push({ kind: "log", text: tag + "(output truncated)" });
  return lines;
}

// Marcajele din editor: doar erorile care au fisier + linie
export function diagnosticsFrom(lines: readonly OutputLine[]): Record<string, ScriptDiagnostic[]> {
  const out: Record<string, ScriptDiagnostic[]> = {};
  for (const l of lines) {
    if (l.kind !== "error" || !l.path || !l.line) continue;
    const message = l.text.replace(TAG, "").replace(LOC, "$3").replace(LOC_STRING, "$3") || l.text;
    (out[l.path] ??= []).push({ line: l.line, message, severity: "error" });
  }
  return out;
}

export function filterLines(lines: readonly OutputLine[], filter: OutputFilter): OutputLine[] {
  return filter === "all" ? lines.slice() : lines.filter(l => l.kind === filter);
}

export function countByKind(lines: readonly OutputLine[]): Record<OutputKind, number> {
  const c: Record<OutputKind, number> = { log: 0, warn: 0, error: 0 };
  for (const l of lines) c[l.kind]++;
  return c;
}
