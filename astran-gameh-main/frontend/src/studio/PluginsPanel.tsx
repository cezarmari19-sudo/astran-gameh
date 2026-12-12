// frontend/src/studio/PluginsPanel.tsx
// Plugin System, faza 1: plugin-urile PROPRII ale utilizatorului. Un plugin e un script Luau + permisiuni declarate. Ruleaza in
// sandbox-ul editorului (WebView, fara retea si fara acces la backend); NU modifica scena direct: operatiile lui trec prin
// applyPluginOps (pluginOps.ts), care aplica doar ce permit permisiunile, iar tu vezi un REZUMAT si apesi Apply (un singur pas
// de Undo). Serverul doar stocheaza plugin-urile (backend: plugins.py) si le compileaza la salvare.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, TextInput, Pressable, ScrollView, StyleSheet, Modal, ActivityIndicator, Platform } from "react-native";
import { showDialog } from "@/src/studio/dialog";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { colors, radius, spacing } from "@/src/theme";
import CodeEditor from "@/src/components/CodeEditor";
import ScriptSandboxWebView, { ScriptSandboxHandle } from "@/src/components/ScriptSandboxWebView";
import { runClientBundle, clientFilesFromProject } from "@/src/sandbox/clientRun";
import { applyPluginOps, pluginSceneSnapshot, summarizeResult, PLUGIN_PERMISSIONS, PluginPermission, PluginResult } from "@/src/studio/pluginOps";
import { toOutputLines, OutputLine } from "@/src/studio/scriptDiagnostics";
import PluginMarket from "@/src/studio/PluginMarket";
import ReportSheet from "@/src/components/ReportSheet";
import { useAuth } from "@/src/context/AuthContext";

type Listing = { listing_id: string; status: "pending" | "approved" | "rejected" | "suspended" | "removed" | "withdrawn" | "superseded"; version?: number; note?: string | null; moderation_state?: string | null };
type Summary = { plugin_id: string; name: string; description: string; permissions: PluginPermission[]; version: number; listing?: Listing | null; origin?: { author?: string; version?: number; listing_id?: string } | null; moderation_disabled?: boolean };
const STATUS_TEXT: Record<Listing["status"], string> = { pending: "În așteptarea aprobării", approved: "Publicat", rejected: "Respins", suspended: "Suspendat de moderare (ai primit motivarea; poți face plângere)", removed: "Eliminat de moderare (ai primit motivarea; poți face plângere)", withdrawn: "Retras", superseded: "Înlocuit de o versiune nouă" };
type Draft = { id: string | null; name: string; description: string; permissions: PluginPermission[]; source: string };
type SceneLike = { objects: any[]; [k: string]: unknown };

const TEMPLATE = `-- Exemplu de plugin: pune un rand de 5 cuburi.
-- Plugin-ul vede scena ca \`workspace\`; obiectele selectate au part:GetAttribute("Selected") == true.
-- Operatiile (create / set / destroy) se aplica DOAR daca ai bifat permisiunea potrivita, si doar dupa ce apesi Apply.
for i = 1, 5 do
\tlocal p = Instance.new("Part")
\tp.Name = "Cube " .. i
\tp.Position = Vector3.new(i * 2, 0, 0)
\tp.Color = Color3.fromRGB(80 + i * 30, 120, 255)
\tp.Parent = workspace
end
print("Created 5 cubes")
`;

type Props = { visible: boolean; onClose: () => void; scene: SceneLike; selIds: string[]; onApply: (next: SceneLike) => void; newId: () => string };

function confirmAsync(msg: string): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(typeof window !== "undefined" && window.confirm(msg));
  return new Promise(res => showDialog(msg, undefined, [
    { text: "Cancel", style: "cancel", onPress: () => res(false) }, { text: "Delete", style: "destructive", onPress: () => res(true) },
  ], { cancelable: true, onDismiss: () => res(false) }));
}

export default function PluginsPanel({ visible, onClose, scene, selIds, onApply, newId }: Props) {
  const sandboxRef = useRef<ScriptSandboxHandle | null>(null);
  const [list, setList] = useState<Summary[]>([]);
  const [max, setMax] = useState(30);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showMarket, setShowMarket] = useState(false);
  const [reportListing, setReportListing] = useState<string | null>(null);   // plugin instalat raportat prin formularul DSA
  const { user } = useAuth();
  // Publicarea: doar grupele 16+ si 18+ (aplicat si pe SERVER din varsta calculata acolo; aici doar nu aratam butonul)
  const canPublish = user?.age_band === "16_17" || user?.age_band === "18_plus";
  const draftSource = useRef("");
  const [result, setResult] = useState<{ r: PluginResult; out: OutputLine[]; name: string; failed: boolean } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const r = await api("/sandbox/plugins");
      setList(Array.isArray(r?.plugins) ? r.plugins : []);
      if (typeof r?.max_plugins === "number") setMax(r.max_plugins);
    } catch (e: any) { setErr(e?.message || "Nu am putut încărca plugin-urile."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (visible) { setOk(null); setResult(null); setDraft(null); load(); } }, [visible, load]);

  function newPlugin() { draftSource.current = TEMPLATE; setDraft({ id: null, name: "My plugin", description: "", permissions: ["scene.create"], source: TEMPLATE }); setErr(null); setResult(null); }

  async function openPlugin(id: string) {
    setBusy(true); setErr(null);
    try {
      const r = await api(`/sandbox/plugins/${id}`);
      const p = r.plugin;
      draftSource.current = p.source;
      setDraft({ id: p.plugin_id, name: p.name, description: p.description ?? "", permissions: p.permissions ?? [], source: p.source });
    } catch (e: any) { setErr(e?.message || "Nu am putut deschide plugin-ul."); }
    finally { setBusy(false); }
  }

  async function save() {
    if (!draft) return;
    setBusy(true); setErr(null); setOk(null);
    try {
      const body = JSON.stringify({ name: draft.name, description: draft.description, permissions: draft.permissions, source: draftSource.current });
      const r = draft.id
        ? await api(`/sandbox/plugins/${draft.id}`, { method: "PUT", body })
        : await api("/sandbox/plugins", { method: "POST", body });
      setDraft({ ...draft, id: r.plugin.plugin_id });
      setOk("Plugin salvat."); await load();
    } catch (e: any) { setErr(e?.message || "Salvarea a eșuat."); }
    finally { setBusy(false); }
  }

  async function remove(p: Summary) {
    if (!(await confirmAsync(`Ștergi plugin-ul „${p.name}”?`))) return;
    setBusy(true); setErr(null);
    try { await api(`/sandbox/plugins/${p.plugin_id}`, { method: "DELETE" }); setList(l => l.filter(x => x.plugin_id !== p.plugin_id)); }
    catch (e: any) { setErr(e?.message || "Ștergerea a eșuat."); }
    finally { setBusy(false); }
  }

  // Ruleaza codul in sandbox cu o COPIE a scenei (selectia = atributul Selected); rezultatul e doar o previzualizare
  async function runSource(name: string, source: string, permissions: PluginPermission[]) {
    setBusy(true); setErr(null); setOk(null); setResult(null);
    try {
      const files = clientFilesFromProject([{ path: "main.lua", source, target: "client" } as any]);
      const res = await runClientBundle(sandboxRef.current, { files, assets: [], scene: pluginSceneSnapshot(scene as any, selIds) });
      if (!res) { setErr("Sandbox-ul nu e disponibil pe acest dispozitiv."); return; }
      const out = toOutputLines(res as any, "", ["main.lua"]);
      const failed = res.errors.length > 0;
      const r = applyPluginOps(scene as any, failed ? [] : (res.ops as any), permissions, newId);   // fara aplicare la erori
      setResult({ r, out, name, failed });
    } catch (e: any) { setErr(e?.message || "Rularea a eșuat."); }
    finally { setBusy(false); }
  }

  async function runFromList(p: Summary) {
    if (p.moderation_disabled) { setErr("Acest plugin a fost dezactivat de moderare și nu poate fi rulat."); return; }
    setBusy(true); setErr(null);
    try { const r = await api(`/sandbox/plugins/${p.plugin_id}`); await runSource(p.name, r.plugin.source, r.plugin.permissions ?? []); }
    catch (e: any) { setErr(e?.message || "Nu am putut rula plugin-ul."); setBusy(false); }
  }

  // Publicare: trimite versiunea curenta la review. NU devine publica pana nu o aproba un admin.
  async function submit(p: Summary) {
    setBusy(true); setErr(null); setOk(null);
    try { await api(`/sandbox/plugins/${p.plugin_id}/submit`, { method: "POST" }); setOk(`„${p.name}” a fost trimis la aprobare. Va apărea public doar după ce un admin îl aprobă.`); await load(); }
    catch (e: any) { setErr(e?.message || "Trimiterea a eșuat."); }
    finally { setBusy(false); }
  }
  async function withdraw(p: Summary) {
    setBusy(true); setErr(null); setOk(null);
    try { await api(`/sandbox/plugins/${p.plugin_id}/withdraw`, { method: "POST" }); setOk(`„${p.name}” a fost retras din piață. Copiile deja instalate rămân ale utilizatorilor.`); await load(); }
    catch (e: any) { setErr(e?.message || "Retragerea a eșuat."); }
    finally { setBusy(false); }
  }

  const togglePerm = (id: PluginPermission) => draft && setDraft({ ...draft, permissions: draft.permissions.includes(id) ? draft.permissions.filter(p => p !== id) : [...draft.permissions, id] });
  const nothing = result && !result.failed && result.r.created + result.r.modified + result.r.deleted === 0;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={st.root} edges={["top", "bottom"]}>
        {/* sandbox fara UI (0x0), montat doar cat panoul e deschis: inchiderea lui opreste orice plugin */}
        <ScriptSandboxWebView gameId="plugin-runner" ref={sandboxRef} />
        <View style={st.header}>
          <Pressable onPress={draft ? () => { setDraft(null); setResult(null); setErr(null); } : onClose} testID="plugins-close">
            <MaterialCommunityIcons name={draft ? "arrow-left" : "close"} size={24} color={colors.onSurface} />
          </Pressable>
          <Text style={st.title}>{draft ? (draft.id ? "Edit plugin" : "New plugin") : "Plugins"}</Text>
          {draft ? <View style={{ width: 24 }} /> : (
            <View style={{ flexDirection: "row", gap: 14 }}>
              <Pressable testID="plugins-browse" onPress={() => setShowMarket(true)} hitSlop={8}><Text style={st.link}>Browse</Text></Pressable>
              <Pressable testID="plugins-new" onPress={newPlugin} hitSlop={8}><Text style={st.link}>+ New</Text></Pressable>
            </View>
          )}
        </View>
        {err ? <Text testID="plugins-error" style={st.err}>{err}</Text> : null}
        {ok ? <Text testID="plugins-ok" style={st.ok}>{ok}</Text> : null}

        {result && (
          <View style={st.resultBox} testID="plugins-result">
            <Text style={st.resultTitle}>{result.failed ? `„${result.name}” a avut o eroare` : `„${result.name}” · previzualizare`}</Text>
            {!result.failed ? <Text style={st.resultLine}>{summarizeResult(result.r)}{result.r.ignored ? ` · ${result.r.ignored} fără efect în editor` : ""}</Text> : null}
            {result.r.rejected.map((m, i) => <Text key={i} style={[st.resultLine, { color: colors.warning }]}>• {m}</Text>)}
            {result.out.map((l, i) => <Text key={`o${i}`} style={[st.resultLine, l.kind === "error" && { color: colors.error }, l.kind === "warn" && { color: colors.warning }]}>{l.text}</Text>)}
            {nothing ? <Text style={st.resultLine}>Plugin-ul nu ar schimba nimic. Verifică permisiunile.</Text> : null}
            <View style={st.row}>
              {!result.failed && !nothing ? (
                <Pressable testID="plugins-apply" onPress={() => { onApply(result.r.scene); setOk("Aplicat. Poți anula cu Undo."); setResult(null); }} style={st.applyBtn}><Text style={st.applyText}>Apply to scene</Text></Pressable>
              ) : null}
              <Pressable testID="plugins-discard" onPress={() => setResult(null)} style={st.chip}><Text style={st.chipText}>Discard</Text></Pressable>
            </View>
          </View>
        )}

        {draft ? (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: spacing.md, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
            <Text style={st.label}>NAME</Text>
            <TextInput testID="plugin-name" value={draft.name} onChangeText={t => setDraft({ ...draft, name: t })} maxLength={48} style={st.input} />
            <Text style={st.label}>DESCRIPTION</Text>
            <TextInput testID="plugin-desc" value={draft.description} onChangeText={t => setDraft({ ...draft, description: t })} maxLength={200} style={st.input} />
            <Text style={st.label}>PERMISSIONS · ce are voie să facă</Text>
            {PLUGIN_PERMISSIONS.map(p => (
              <Pressable key={p.id} testID={`plugin-perm-${p.id}`} onPress={() => togglePerm(p.id)} style={st.perm}>
                <MaterialCommunityIcons name={draft.permissions.includes(p.id) ? "checkbox-marked" : "checkbox-blank-outline"} size={22} color={draft.permissions.includes(p.id) ? colors.brand : colors.onSurface3} />
                <Text style={st.permText}>{p.label}</Text>
              </Pressable>
            ))}
            <Text style={st.hint}>Plugin-ul rulează izolat: fără rețea, fără acces la contul sau la datele altor utilizatori. Fără permisiune bifată, operația respectivă se refuză.</Text>
            <Text style={st.label}>SOURCE (Luau)</Text>
            <View style={st.editor}>
              <CodeEditor path="plugin.lua" initialSource={draft.source} onChange={(_p, s) => { draftSource.current = s; }} />
            </View>
            <View style={st.row}>
              <Pressable testID="plugin-save" disabled={busy} onPress={save} style={[st.applyBtn, busy && { opacity: 0.5 }]}>{busy ? <ActivityIndicator color={colors.onBrand} /> : <Text style={st.applyText}>Save</Text>}</Pressable>
              <Pressable testID="plugin-run" disabled={busy} onPress={() => runSource(draft.name, draftSource.current, draft.permissions)} style={[st.chip, busy && { opacity: 0.5 }]}><Text style={st.chipText}>Run on scene</Text></Pressable>
            </View>
            <Text style={st.hint}>Run face doar o previzualizare; scena se schimbă abia când apeși Apply.</Text>
          </ScrollView>
        ) : loading ? <View style={st.center}><ActivityIndicator color={colors.brand} /></View> : (
          <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }}>
            <Text style={st.hint}>{selIds.length > 0 ? `${selIds.length} obiect(e) selectate: plugin-urile le văd cu atributul Selected.` : "Nimic selectat în scenă."} · {list.length}/{max} plugin-uri</Text>
            {list.length === 0 ? <Text style={st.empty}>Nu ai plugin-uri. Apasă „+ New” ca să creezi unul (vine cu un exemplu).</Text> : null}
            {list.map(p => (
              <View key={p.plugin_id} style={st.card} testID={`plugin-${p.plugin_id}`}>
                <Text style={st.name}>{p.name}</Text>
                {p.description ? <Text style={st.meta}>{p.description}</Text> : null}
                <Text style={st.meta}>{p.permissions.length ? p.permissions.join(" · ") : "fără permisiuni (doar citește)"} · v{p.version}</Text>
                {p.moderation_disabled ? <Text testID={`plugin-disabled-${p.plugin_id}`} style={[st.meta, { color: colors.error }]}>Dezactivat de moderare: nu mai poate fi rulat.</Text> : null}
                {p.origin ? <Text style={st.meta}>Instalat de la {p.origin.author ?? "?"} (v{p.origin.version ?? "?"})</Text> : null}
                {p.listing ? <Text testID={`plugin-status-${p.plugin_id}`} style={[st.meta, p.listing.status === "rejected" && { color: colors.error }, p.listing.status === "approved" && { color: colors.brand }]}>
                  {STATUS_TEXT[p.listing.status] ?? p.listing.status}{p.listing.version ? ` (v${p.listing.version})` : ""}{p.listing.note ? ` · ${p.listing.note}` : ""}</Text> : null}
                <View style={st.row}>
                  <Pressable testID={`plugin-run-${p.plugin_id}`} disabled={busy || !!p.moderation_disabled} onPress={() => runFromList(p)} style={[st.applyBtn, (busy || p.moderation_disabled) && { opacity: 0.4 }]}><Text style={st.applyText}>Run</Text></Pressable>
                  <Pressable testID={`plugin-edit-${p.plugin_id}`} disabled={busy} onPress={() => openPlugin(p.plugin_id)} style={st.chip}><Text style={st.chipText}>Edit</Text></Pressable>
                  <Pressable testID={`plugin-delete-${p.plugin_id}`} disabled={busy} onPress={() => remove(p)} style={st.chip}><Text style={[st.chipText, { color: colors.error }]}>Delete</Text></Pressable>
                </View>
                {p.origin?.listing_id ? (
                  <View style={st.row}>
                    <Pressable testID={`plugin-report-${p.plugin_id}`} onPress={() => setReportListing(p.origin!.listing_id!)} style={st.chip}><Text style={st.chipText}>Report this plugin</Text></Pressable>
                  </View>
                ) : null}
                {!p.origin && !canPublish ? <Text style={st.meta}>Publicarea de plugin-uri e disponibilă doar utilizatorilor de 16 ani sau peste.</Text> : null}
                {!p.origin && canPublish ? (
                  <View style={st.row}>
                    {p.listing?.status !== "pending" ? <Pressable testID={`plugin-submit-${p.plugin_id}`} disabled={busy} onPress={() => submit(p)} style={st.chip}><Text style={st.chipText}>Publish for review</Text></Pressable> : null}
                    {p.listing && ["pending", "approved", "suspended"].includes(p.listing.status) ? <Pressable testID={`plugin-withdraw-${p.plugin_id}`} disabled={busy} onPress={() => withdraw(p)} style={st.chip}><Text style={st.chipText}>Withdraw</Text></Pressable> : null}
                  </View>
                ) : null}
              </View>
            ))}
          </ScrollView>
        )}
        {reportListing ? <ReportSheet visible targetType="plugin" targetId={reportListing} onClose={() => setReportListing(null)} /> : null}
        <PluginMarket visible={showMarket} onClose={() => setShowMarket(false)} onInstalled={() => { setOk("Plugin instalat."); load(); }} />
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: spacing.md },
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 17 },
  link: { color: colors.brand, fontWeight: "800", fontSize: 14 },
  err: { color: colors.error, fontSize: 12, paddingHorizontal: spacing.md, paddingBottom: 6 },
  ok: { color: colors.brand, fontSize: 12, fontWeight: "700", paddingHorizontal: spacing.md, paddingBottom: 6 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  empty: { color: colors.onSurface3, textAlign: "center", padding: 24 },
  hint: { color: colors.onSurface3, fontSize: 12, lineHeight: 17, marginTop: 6 },
  label: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginTop: 14, marginBottom: 4 },
  input: { color: colors.onSurface, backgroundColor: colors.surface3, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14 },
  perm: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40 },
  permText: { color: colors.onSurface2, fontSize: 13, flex: 1 },
  editor: { height: 300, borderRadius: radius.md, overflow: "hidden", borderWidth: 1, borderColor: colors.border },
  row: { flexDirection: "row", gap: 8, marginTop: 12, flexWrap: "wrap", alignItems: "center" },
  card: { backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 4 },
  name: { color: colors.onSurface, fontWeight: "800", fontSize: 15 },
  meta: { color: colors.onSurface3, fontSize: 12 },
  applyBtn: { backgroundColor: colors.brand, borderRadius: radius.md, minHeight: 42, paddingHorizontal: 18, alignItems: "center", justifyContent: "center" },
  applyText: { color: colors.onBrand, fontWeight: "800", fontSize: 13 },
  chip: { minHeight: 42, paddingHorizontal: 16, justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  chipText: { color: colors.onSurface2, fontSize: 13, fontWeight: "700" },
  resultBox: { margin: spacing.md, marginTop: 0, padding: 12, backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.brand, gap: 3 },
  resultTitle: { color: colors.onSurface, fontWeight: "800", fontSize: 14 },
  resultLine: { color: colors.onSurface2, fontSize: 12, fontFamily: "monospace" },
});
