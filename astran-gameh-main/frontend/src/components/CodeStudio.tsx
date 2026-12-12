// frontend/src/components/CodeStudio.tsx
// Code Editor / File Explorer real pentru Game Studio - inlocuieste vechiul ScriptEditor
// (lista plata de fisiere). Compune: FileExplorer (arbore de foldere/fisiere) + tab-uri
// pentru fisiere deschise simultan + breadcrumbs + CodeEditor (CodeMirror) + consola de Run.
//
// Detine STATE-UL REAL al proiectului ({files, folders}) si aplica toate operatiile
// (create/rename/move/delete/duplicate) direct pe aceasta structura - FileExplorer doar
// afiseaza si cere operatii, nu tine el insusi vreo copie a datelor.
import React, { useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, Pressable, Modal, ScrollView, Platform, KeyboardAvoidingView } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { colors, radius, spacing } from "@/src/theme";
import { api } from "@/src/api/client";
import FileExplorer from "./FileExplorer";
import ScriptSandboxWebView, { ScriptSandboxHandle } from "./ScriptSandboxWebView";
import { clientFilesFromProject } from "@/src/sandbox/clientRun";
import { PRELUDE_SOURCE } from "@/src/sandbox/preludeSource";
import type { SandboxResult } from "@/src/sandbox/runtime";
import CodeEditor from "./CodeEditor";
import {
  OutputLine, OutputFilter, ScriptDiagnostic, toOutputLines, diagnosticsFrom, filterLines, countByKind,
} from "@/src/studio/scriptDiagnostics";
import {
  ProjectState, ProjectFile, FileTarget, nameOf, parentPath, joinPath, rewritePrefix,
  isSameOrInside, movedInto, ancestorsOf, isRunnable, targetOf,
} from "@/src/studio/projectTree";

type RunLine = OutputLine; // { kind: log | warn | error, text, path?, line? } - vezi scriptDiagnostics.ts

type Props = {
  visible: boolean;
  project: ProjectState;
  onChange: (project: ProjectState) => void; // notifica parintele (create.tsx) - marcheaza dirty pentru Save general
  onClose: () => void;
  onSave: () => void; // Save-ul general al jocului (acelasi buton ca inainte, din create.tsx)
  saving: boolean;
  saved: boolean;
};

function starterContent(path: string): string {
  if (isRunnable(path)) {
    const isMain = path === "main.lua";
    return isMain
      ? "-- ruleaza primul, la intrarea in joc\n"
      : `-- ${nameOf(path)}\n`;
  }
  return "";
}

export default function CodeStudio({ visible, project, onChange, onClose, onSave, saving, saved }: Props) {
  const [openPaths, setOpenPaths] = useState<string[]>(() => (project.files[0] ? [project.files[0].path] : []));
  const [activePath, setActivePath] = useState<string | null>(() => project.files[0]?.path ?? null);
  const [dirtyPaths, setDirtyPaths] = useState<Set<string>>(new Set());
  const [findSignal, setFindSignal] = useState(0);
  const [showExplorer, setShowExplorer] = useState(true);
  const [running, setRunning] = useState(false);
  const [showConsole, setShowConsole] = useState(false);
  const [runLines, setRunLines] = useState<RunLine[]>([]);
  const [outputFilter, setOutputFilter] = useState<OutputFilter>("all");
  // Erorile ultimei rulari, marcate pe linie in editor (per fisier) + cerere de salt la o linie (din consola)
  const [diagnostics, setDiagnostics] = useState<Record<string, ScriptDiagnostic[]>>({});
  const [gotoReq, setGotoReq] = useState<{ path: string; line: number; id: number } | undefined>(undefined);
  // Sandbox-ul local (WebView -> Worker -> Luau WASM) pentru fisierele marcate Client: aceleasi
  // limite si acelasi preludiu ca la jocul real (vezi src/sandbox/runtime.ts).
  const sandboxRef = useRef<ScriptSandboxHandle>(null);
  // Numar de rulare: o rulare oprita/inlocuita nu mai are voie sa scrie in consola.
  const runSeq = useRef(0);
  const [closeConfirm, setCloseConfirm] = useState<{ path: string } | null>(null);

  // Continut "de referinta" per path la momentul ultimului load in editor - folosit doar
  // ca sa stim ce sa trimitem catre CodeEditor cand se deschide un tab (vezi CodeEditor.tsx,
  // "initialSource" se citeste o singura data la schimbarea de path, nu la fiecare tasta).
  const fileByPath = useMemo(() => {
    const m = new Map<string, ProjectFile>();
    for (const f of project.files) m.set(f.path, f);
    return m;
  }, [project.files]);

  function updateProject(next: ProjectState) {
    onChange(next);
  }

  function openTab(path: string) {
    setOpenPaths(prev => (prev.includes(path) ? prev : [...prev, path]));
    setActivePath(path);
    setShowExplorer(Platform.OS !== "web" ? false : showExplorer); // pe telefon, deschiderea unui fisier ascunde explorer-ul ca sa incapa editorul
  }

  function closeTabForce(path: string) {
    setOpenPaths(prev => prev.filter(p => p !== path));
    setDirtyPaths(prev => { const n = new Set(prev); n.delete(path); return n; });
    setActivePath(prev => {
      if (prev !== path) return prev;
      const remaining = openPaths.filter(p => p !== path);
      return remaining.length > 0 ? remaining[remaining.length - 1] : null;
    });
  }

  function requestCloseTab(path: string) {
    if (dirtyPaths.has(path)) { setCloseConfirm({ path }); return; }
    closeTabForce(path);
  }

  function onEditorChange(path: string, source: string) {
    setDirtyPaths(prev => new Set(prev).add(path));
    const next: ProjectFile[] = project.files.map(f => (f.path === path ? { ...f, source } : f));
    updateProject({ ...project, files: next });
  }

  function markSaved(paths: string[]) {
    setDirtyPaths(prev => {
      const n = new Set(prev);
      for (const p of paths) n.delete(p);
      return n;
    });
  }

  // ---------- operatii din FileExplorer, aplicate pe structura reala ----------

  function handleCreateFile(path: string) {
    const file: ProjectFile = { path, source: starterContent(path) };
    updateProject({ ...project, files: [...project.files, file] });
    openTab(path);
  }

  function handleCreateFolder(path: string) {
    if (project.folders.includes(path)) return;
    updateProject({ ...project, folders: [...project.folders, path] });
  }

  function handleRename(oldPath: string, newPath: string, isFolder: boolean) {
    if (isFolder) {
      const files = project.files.map(f => (isSameOrInside(f.path, oldPath) ? { ...f, path: rewritePrefix(f.path, oldPath, newPath) } : f));
      const folders = project.folders.map(f => (isSameOrInside(f, oldPath) ? rewritePrefix(f, oldPath, newPath) : f));
      updateProject({ ...project, files, folders });
      setOpenPaths(prev => prev.map(p => (isSameOrInside(p, oldPath) ? rewritePrefix(p, oldPath, newPath) : p)));
      setActivePath(prev => (prev && isSameOrInside(prev, oldPath) ? rewritePrefix(prev, oldPath, newPath) : prev));
      setDirtyPaths(prev => new Set(Array.from(prev).map(p => (isSameOrInside(p, oldPath) ? rewritePrefix(p, oldPath, newPath) : p))));
    } else {
      const files = project.files.map(f => (f.path === oldPath ? { ...f, path: newPath } : f));
      updateProject({ ...project, files });
      setOpenPaths(prev => prev.map(p => (p === oldPath ? newPath : p)));
      setActivePath(prev => (prev === oldPath ? newPath : prev));
      setDirtyPaths(prev => {
        if (!prev.has(oldPath)) return prev;
        const n = new Set(prev); n.delete(oldPath); n.add(newPath); return n;
      });
    }
  }

  function handleMove(path: string, destFolder: string | null, isFolder: boolean) {
    if (isFolder) {
      const newPath = joinPath(destFolder, nameOf(path));
      handleRename(path, newPath, true);
    } else {
      const newPath = movedInto(path, destFolder);
      handleRename(path, newPath, false);
    }
  }

  function handleDelete(path: string, isFolder: boolean) {
    if (isFolder) {
      const files = project.files.filter(f => !isSameOrInside(f.path, path));
      const folders = project.folders.filter(f => !isSameOrInside(f, path));
      updateProject({ ...project, files, folders });
      const removedPaths = project.files.filter(f => isSameOrInside(f.path, path)).map(f => f.path);
      removedPaths.forEach(closeTabForce);
    } else {
      const files = project.files.filter(f => f.path !== path);
      updateProject({ ...project, files });
      closeTabForce(path);
    }
  }

  function handleDuplicate(path: string) {
    const src = project.files.find(f => f.path === path);
    if (!src) return;
    const parent = parentPath(path);
    const base = nameOf(path);
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    let n = 1;
    let candidate = joinPath(parent, `${stem}_copy${ext}`);
    const existing = new Set(project.files.map(f => f.path));
    while (existing.has(candidate)) { n += 1; candidate = joinPath(parent, `${stem}_copy${n}${ext}`); }
    updateProject({ ...project, files: [...project.files, { path: candidate, source: src.source }] });
    openTab(candidate);
  }

  // Server/Client: doar pentru fisierele .lua/.luau conteaza (vezi isRunnable) - restul
  // fisierelor (README, etc.) nu ajung oricum in sandbox, indiferent de target.
  function handleSetTarget(path: string, target: FileTarget) {
    const next: ProjectFile[] = project.files.map(f => (f.path === path ? { ...f, target } : f));
    updateProject({ ...project, files: next });
    setDirtyPaths(prev => new Set(prev).add(path));
  }

  // ---------- Run: fisierele Server pe server, fisierele Client local pe telefon ----------

  // r.output e un array de {level, msg} (vezi runner.py). Avertismentele (warn) raman separate de erori, iar erorile cu
  // "fisier:linie:" primesc fisier + linie, ca sa poata fi marcate in editor si deschise din consola.
  function resultLines(r: { output?: any[]; errors?: string[]; truncated?: boolean }, tag: string): RunLine[] {
    return toOutputLines(r, tag, project.files.map(f => f.path));
  }

  // Deschide fisierul si sare la linia erorii (tab-ul se deschide daca nu era deschis)
  function openAt(path: string, line: number) {
    openTab(path);
    setGotoReq({ path, line, id: Date.now() });
  }

  async function runProject() {
    const seq = ++runSeq.current;
    const alive = () => runSeq.current === seq;
    setRunning(true);
    setShowConsole(true);
    setDiagnostics({});
    setRunLines([{ kind: "log", text: "Running..." }]);
    try {
      const hasServer = project.files.some(f => isRunnable(f.path) && targetOf(f) === "server");
      const clientFiles = clientFilesFromProject(project.files);
      // Etichetele apar doar cand ruleaza ambele parti, ca sa se vada de unde vine fiecare linie.
      const both = hasServer && clientFiles.length > 0;
      const lines: RunLine[] = [];

      if (hasServer) {
        const r = await api("/sandbox/run", {
          method: "POST",
          body: JSON.stringify({ files: project.files.map(f => ({ path: f.path, source: f.source, target: targetOf(f) })) }),
        });
        if (!alive()) return;
        lines.push(...resultLines(r, both ? "[server] " : ""));
      }

      if (clientFiles.length > 0) {
        setRunLines([...lines, { kind: "log", text: "Running client scripts..." }]);
        const r: SandboxResult | undefined = await sandboxRef.current?.run({
          files: clientFiles,
          preludeSource: PRELUDE_SOURCE,
        });
        if (!alive()) return;
        if (r) lines.push(...resultLines(r, both ? "[client] " : ""));
        else lines.push({ kind: "error", text: "Client sandbox is not available" });
      }

      if (lines.length === 0) lines.push({ kind: "log", text: "No output (no runnable .lua/.luau files, or nothing printed)." });
      setRunLines(lines);
      setDiagnostics(diagnosticsFrom(lines));
    } catch (e: any) {
      if (alive()) setRunLines([{ kind: "error", text: e.message || "Run failed" }]);
    } finally {
      if (alive()) setRunning(false);
    }
  }

  // Stop: scripturile client se opresc garantat (WebView recreat => Worker distrus); cererea
  // catre server nu mai poate fi anulata, dar rezultatul ei e ignorat.
  function stopProject() {
    runSeq.current++;
    sandboxRef.current?.stop();
    setRunning(false);
    setRunLines(prev => [...prev, { kind: "log", text: "Stopped." }]);
  }

  function saveAll() {
    markSaved(Array.from(dirtyPaths));
    onSave();
  }

  const activeFile = activePath ? fileByPath.get(activePath) : null;
  const breadcrumbParts = activePath ? activePath.split("/") : [];
  const anyDirty = dirtyPaths.size > 0;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        {/* Sandbox pentru Run-ul fisierelor Client: fara UI (0x0). Se monteaza doar cat Modal-ul e
            deschis, deci inchiderea editorului il distruge (si opreste orice script). */}
        <ScriptSandboxWebView gameId="code-studio" ref={sandboxRef} />
        <View style={styles.topBar}>
          <Pressable testID="cs-toggle-explorer" onPress={() => setShowExplorer(v => !v)} hitSlop={8} style={styles.topBtn}>
            <MaterialCommunityIcons name="file-tree-outline" size={20} color={showExplorer ? colors.brand : colors.onSurface2} />
          </Pressable>
          <Text style={styles.topTitle}>Code {saved ? "· Saved ✓" : anyDirty ? "· Unsaved changes" : ""}</Text>
          <Pressable testID="cs-run" onPress={running ? stopProject : runProject} hitSlop={8} style={styles.topBtn}>
            {running ? <MaterialCommunityIcons name="stop-circle-outline" size={22} color={colors.error} /> : <MaterialCommunityIcons name="play-circle-outline" size={22} color={colors.brand} />}
          </Pressable>
          <Pressable testID="cs-find" onPress={() => setFindSignal(s => s + 1)} hitSlop={8} style={styles.topBtn} disabled={!activePath}>
            <MaterialCommunityIcons name="magnify" size={20} color={activePath ? colors.onSurface2 : colors.onSurface3} />
          </Pressable>
          <Pressable testID="cs-save" onPress={saveAll} style={styles.saveBtn} disabled={saving}>
            <Text style={styles.saveBtnText}>{saving ? "..." : "Save"}</Text>
          </Pressable>
          <Pressable testID="cs-close" onPress={onClose} hitSlop={8} style={styles.topBtn}>
            <MaterialCommunityIcons name="close" size={22} color={colors.onSurface} />
          </Pressable>
        </View>

        <View style={styles.body}>
          {showExplorer ? (
            <View style={styles.explorerCol}>
              <FileExplorer
                project={project}
                openPath={activePath}
                dirtyPaths={dirtyPaths}
                onOpen={openTab}
                onCreateFile={handleCreateFile}
                onCreateFolder={handleCreateFolder}
                onRename={handleRename}
                onMove={handleMove}
                onDelete={handleDelete}
                onDuplicate={handleDuplicate}
              />
            </View>
          ) : null}

          <View style={styles.editorCol}>
            {openPaths.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsBar} contentContainerStyle={{ alignItems: "center" }}>
                {openPaths.map(p => {
                  const isActive = p === activePath;
                  const isDirty = dirtyPaths.has(p);
                  return (
                    <Pressable
                      key={p}
                      testID={`cs-tab-${p}`}
                      onPress={() => setActivePath(p)}
                      style={[styles.tab, isActive && styles.tabActive]}
                    >
                      <Text style={[styles.tabText, isActive && { color: colors.onSurface }]} numberOfLines={1}>{nameOf(p)}</Text>
                      {isDirty ? <View style={styles.tabDirtyDot} /> : null}
                      <Pressable testID={`cs-tab-close-${p}`} onPress={() => requestCloseTab(p)} hitSlop={8} style={{ marginLeft: 4 }}>
                        <MaterialCommunityIcons name="close" size={13} color={colors.onSurface3} />
                      </Pressable>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            {activePath ? (
              <View style={styles.breadcrumbBar}>
                <MaterialCommunityIcons name="folder-outline" size={12} color={colors.onSurface3} />
                {breadcrumbParts.map((part, i) => (
                  <React.Fragment key={i}>
                    {i > 0 ? <Text style={styles.breadcrumbSep}>/</Text> : null}
                    <Text style={[styles.breadcrumbText, i === breadcrumbParts.length - 1 && { color: colors.onSurface2, fontWeight: "700" }]} numberOfLines={1}>
                      {part}
                    </Text>
                  </React.Fragment>
                ))}
                {activeFile && isRunnable(activeFile.path) ? (
                  <View style={styles.targetRow}>
                    <Pressable
                      testID="cs-target-server"
                      onPress={() => handleSetTarget(activeFile.path, "server")}
                      style={[styles.targetChip, targetOf(activeFile) === "server" && styles.targetChipActiveServer]}
                    >
                      <Text style={[styles.targetChipText, targetOf(activeFile) === "server" && styles.targetChipTextActive]}>Server</Text>
                    </Pressable>
                    <Pressable
                      testID="cs-target-client"
                      onPress={() => handleSetTarget(activeFile.path, "client")}
                      style={[styles.targetChip, targetOf(activeFile) === "client" && styles.targetChipActiveClient]}
                    >
                      <Text style={[styles.targetChipText, targetOf(activeFile) === "client" && styles.targetChipTextActive]}>Client</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            ) : null}
            {activeFile && isRunnable(activeFile.path) && targetOf(activeFile) === "client" ? (
              <View style={styles.targetHint}>
                <MaterialCommunityIcons name="information-outline" size={13} color={colors.onSurface3} />
                <Text style={styles.targetHintText}>
                  Marcat Client: ruleaza pe telefonul jucatorului, in sandbox (nu pe server). Punctul de intrare e main (daca e marcat Client) sau client/main; Run il porneste aici, local.
                </Text>
              </View>
            ) : null}

            {activeFile ? (
              <CodeEditor
                key={activePath /* fortam un CodeEditor "curat" per fisier - simplu si robust */}
                path={activeFile.path}
                initialSource={activeFile.source}
                onChange={onEditorChange}
                findSignal={findSignal}
                diagnostics={diagnostics}
                gotoRequest={gotoReq}
              />
            ) : (
              <View style={styles.emptyState}>
                <MaterialCommunityIcons name="file-code-outline" size={40} color={colors.onSurface3} />
                <Text style={styles.emptyStateText}>No file open. Pick one from the explorer, or create a new one.</Text>
              </View>
            )}
          </View>
        </View>

        {showConsole ? (
          <View style={styles.console}>
            <View style={styles.consoleHeader}>
              <Text style={styles.consoleTitle}>Output</Text>
              <View style={{ flex: 1 }} />
              <Pressable testID="cs-console-clear" onPress={() => { setRunLines([]); setDiagnostics({}); }} hitSlop={8} style={{ marginRight: 12 }}>
                <MaterialCommunityIcons name="delete-sweep-outline" size={18} color={colors.onSurface3} />
              </Pressable>
              <Pressable testID="cs-console-close" onPress={() => setShowConsole(false)} hitSlop={8}>
                <MaterialCommunityIcons name="close" size={16} color={colors.onSurface3} />
              </Pressable>
            </View>
            <View style={styles.consoleFilters}>
              {(["all", "log", "warn", "error"] as OutputFilter[]).map(f => {
                const counts = countByKind(runLines);
                const n = f === "all" ? runLines.length : counts[f];
                const on = outputFilter === f;
                return (
                  <Pressable key={f} testID={`cs-console-filter-${f}`} onPress={() => setOutputFilter(f)} style={[styles.filterChip, on && styles.filterChipOn]}>
                    <Text style={[styles.filterChipText, on && { color: colors.brand }, f === "error" && n > 0 && { color: colors.error }, f === "warn" && n > 0 && { color: colors.warning }]}>
                      {f === "all" ? "All" : f === "log" ? "Logs" : f === "warn" ? "Warnings" : "Errors"} {n}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <ScrollView style={{ maxHeight: 170 }}>
              {filterLines(runLines, outputFilter).map((l, i) => {
                const color = l.kind === "error" ? colors.error : l.kind === "warn" ? colors.warning : undefined;
                const jump = l.path && l.line ? () => openAt(l.path!, l.line!) : undefined;
                return (
                  <Pressable key={i} testID={`cs-console-line-${i}`} disabled={!jump} onPress={jump}>
                    <Text style={[styles.consoleLine, color ? { color } : null, jump && { textDecorationLine: "underline" }]}>{l.text}</Text>
                  </Pressable>
                );
              })}
              {runLines.length > 0 && filterLines(runLines, outputFilter).length === 0 ? <Text style={styles.consoleLine}>Nimic de afișat pentru acest filtru.</Text> : null}
            </ScrollView>
          </View>
        ) : null}

        <Modal visible={closeConfirm !== null} transparent animationType="fade" onRequestClose={() => setCloseConfirm(null)}>
          <View style={styles.sheetBackdrop}>
            <View style={styles.sheetBox}>
              <Text style={styles.sheetTitle}>Unsaved changes</Text>
              <Text style={styles.hintSmall}>"{closeConfirm ? nameOf(closeConfirm.path) : ""}" has changes that aren't saved yet.</Text>
              <View style={styles.dialogRow}>
                <Pressable testID="cs-close-confirm-cancel" onPress={() => setCloseConfirm(null)} style={styles.ghostBtn}>
                  <Text style={styles.ghostBtnText}>Keep editing</Text>
                </Pressable>
                <Pressable
                  testID="cs-close-confirm-discard"
                  onPress={() => { if (closeConfirm) closeTabForce(closeConfirm.path); setCloseConfirm(null); }}
                  style={[styles.primaryBtn, { backgroundColor: colors.error }]}
                >
                  <Text style={styles.primaryBtnText}>Close without saving</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  topBar: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: spacing.md, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border, paddingTop: Platform.OS === "ios" ? 50 : 14 },
  topBtn: { padding: 6 },
  topTitle: { flex: 1, color: colors.onSurface2, fontSize: 12, fontWeight: "700", marginLeft: 4 },
  saveBtn: { backgroundColor: colors.brand, borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 8, marginLeft: 4 },
  saveBtnText: { color: colors.onBrand, fontWeight: "900", fontSize: 13 },
  body: { flex: 1, flexDirection: "row" },
  explorerCol: { width: 220 },
  editorCol: { flex: 1 },
  tabsBar: { flexDirection: "row", borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, maxHeight: 40 },
  tab: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 10, borderRightWidth: 1, borderColor: colors.border, maxWidth: 160 },
  tabActive: { backgroundColor: colors.surface2, borderBottomWidth: 2, borderBottomColor: colors.brand },
  tabText: { color: colors.onSurface3, fontSize: 12, fontWeight: "600", flexShrink: 1 },
  tabDirtyDot: { width: 5, height: 5, borderRadius: 2.5, backgroundColor: colors.brand, marginLeft: 5 },
  breadcrumbBar: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: colors.surface2, borderBottomWidth: 1, borderColor: colors.border },
  breadcrumbText: { color: colors.onSurface3, fontSize: 10.5, fontFamily: "monospace" },
  breadcrumbSep: { color: colors.onSurface3, fontSize: 10.5, marginHorizontal: 1 },
  // Toggle Server/Client: doar pentru fisierele .lua/.luau (vezi isRunnable), langa breadcrumbs.
  targetRow: { flexDirection: "row", marginLeft: "auto", gap: 4 },
  targetChip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  targetChipActiveServer: { backgroundColor: colors.brandTint, borderColor: colors.brand },
  targetChipActiveClient: { backgroundColor: "rgba(255,180,0,0.18)", borderColor: "#FFB400" },
  targetChipText: { color: colors.onSurface3, fontSize: 10, fontWeight: "800" },
  targetChipTextActive: { color: colors.onSurface },
  targetHint: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: "rgba(255,180,0,0.08)", borderBottomWidth: 1, borderColor: colors.border },
  targetHintText: { flex: 1, color: colors.onSurface3, fontSize: 10.5, lineHeight: 14 },
  emptyState: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: spacing.xl },
  emptyStateText: { color: colors.onSurface3, fontSize: 13, textAlign: "center" },
  console: { borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2, padding: spacing.sm },
  consoleHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  consoleTitle: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1, textTransform: "uppercase" },
  consoleFilters: { flexDirection: "row", gap: 6, marginBottom: 4 },
  filterChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.border },
  filterChipOn: { borderColor: colors.brand },
  filterChipText: { color: colors.onSurface2, fontSize: 11, fontWeight: "700" },
  consoleLine: { color: colors.onSurface2, fontSize: 11, fontFamily: "monospace", paddingVertical: 1 },
  sheetBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center", padding: spacing.xl },
  sheetBox: { width: "100%", maxWidth: 380, backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.lg, borderWidth: 1, borderColor: colors.borderStrong },
  sheetTitle: { color: colors.onSurface, fontSize: 15, fontWeight: "800", marginBottom: 8 },
  hintSmall: { color: colors.onSurface3, fontSize: 12, marginBottom: 8 },
  dialogRow: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: spacing.md },
  ghostBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: radius.pill, alignItems: "center" },
  ghostBtnText: { color: colors.onSurface2, fontWeight: "700", fontSize: 13 },
  primaryBtn: { backgroundColor: colors.brand, paddingHorizontal: 16, paddingVertical: 10, borderRadius: radius.pill, alignItems: "center" },
  primaryBtnText: { color: colors.onBrand, fontWeight: "900", fontSize: 13 },
});