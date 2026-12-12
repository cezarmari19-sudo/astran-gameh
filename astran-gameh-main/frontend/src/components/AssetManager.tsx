// frontend/src/components/AssetManager.tsx
// Toolbox + Asset Manager (extinde AssetPicker, nu il inlocuieste: Shop-ul si modelele atasate jocului raman in AssetPicker,
// deschis de aici cu "Shop & this game").
//   Mine      - modelele proprii din Studio (/studio/models): cautare, preview, Rename, Export, Delete
//   Materials - materialele obiectelor si ale terenului: se aplica pe selectie / pe pensula de teren
//   Import    - importa un model dintr-un fisier JSON (lipit); validat local si APOI de server (tip, limite, proprietar)
// Nu exista tab-uri pentru Images / Sounds / Animations / UI Assets: platforma nu are stocare + moderare pentru ele.
import React, { useCallback, useEffect, useState } from "react";
import { showDialog } from "@/src/studio/dialog";
import { View, Text, TextInput, StyleSheet, Pressable, ScrollView, ActivityIndicator, Modal, Platform, Share } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { colors, radius, spacing } from "@/src/theme";
import ModelPreview from "@/src/components/ModelPreview";
import { exportModelFile, parseModelFile, renameParts, matchesQuery } from "@/src/studio/assetLibrary";
import { parseObj, looksLikeObj } from "@/src/studio/objImport";
import { SCENE_MATERIALS, SceneMaterial, materialParams } from "@/src/studio/sceneProps";
import { TERRAIN_MATERIALS, TERRAIN_COLORS } from "@/src/studio/terrain";

type ModelSummary = { model_id: string; name: string; part_count: number; updated_at?: string };
type Preview = { types: Record<string, number>; colors: string[]; parts: any[] };

type Props = {
  visible: boolean;
  onClose: () => void;
  onOpenShop: () => void;                              // deschide AssetPicker (Shop + modelele atasate jocului)
  hasSelection: boolean;                               // exista obiecte selectate in scena
  terrainExists: boolean;
  onApplyMaterial: (m: SceneMaterial | undefined) => void;
  onPickTerrainMaterial: (index: number) => void;
  onInsertModel: (parts: any[], name: string) => string | null; // null = inserat; altfel mesajul de eroare
};

function confirmAsync(title: string, message: string): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(typeof window !== "undefined" && window.confirm(`${title}\n${message}`));
  return new Promise(res => showDialog(title, message, [
    { text: "Cancel", style: "cancel", onPress: () => res(false) },
    { text: "Delete", style: "destructive", onPress: () => res(true) },
  ], { cancelable: true, onDismiss: () => res(false) }));
}

export default function AssetManager({ visible, onClose, onOpenShop, hasSelection, terrainExists, onApplyMaterial, onPickTerrainMaterial, onInsertModel }: Props) {
  const [tab, setTab] = useState<"mine" | "materials" | "import">("mine");
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [exported, setExported] = useState<{ name: string; text: string } | null>(null);
  const [importText, setImportText] = useState("");
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const r = await api("/studio/models");
      setModels(Array.isArray(r?.models) ? r.models : []);
    } catch (e: any) { setErr(e?.message || "Nu am putut încărca modelele."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (visible) load(); }, [visible, load]);

  async function fetchModel(id: string) {
    const r = await api(`/studio/models/${id}`);
    if (!r?.model || !Array.isArray(r.model.parts)) throw new Error("Model invalid.");
    return r.model as { name?: string; parts: any[] };
  }

  async function togglePreview(id: string) {
    if (previews[id]) { setPreviews(p => { const n = { ...p }; delete n[id]; return n; }); return; }
    setBusyId(id); setErr(null);
    try {
      const m = await fetchModel(id);
      const types: Record<string, number> = {};
      const cols: string[] = [];
      for (const p of m.parts) {
        if (p.type !== "group") types[p.type] = (types[p.type] ?? 0) + 1;
        if (p.type !== "group" && typeof p.color === "string" && !cols.includes(p.color) && cols.length < 12) cols.push(p.color);
      }
      setPreviews({ [id]: { types, colors: cols, parts: m.parts } }); // un singur context 3D deschis odata
    } catch (e: any) { setErr(e?.message || "Preview eșuat."); }
    finally { setBusyId(null); }
  }

  async function doExport(m: ModelSummary) {
    setBusyId(m.model_id); setErr(null);
    try {
      const full = await fetchModel(m.model_id);
      setExported({ name: m.name, text: exportModelFile({ name: full.name ?? m.name, parts: full.parts }) });
    } catch (e: any) { setErr(e?.message || "Export eșuat."); }
    finally { setBusyId(null); }
  }

  async function doInsert(m: ModelSummary) {
    setBusyId(m.model_id); setErr(null);
    try {
      const full = await fetchModel(m.model_id);
      const error = onInsertModel(full.parts, m.name);
      if (error) setErr(error);
      else onClose();
    } catch (e: any) { setErr(e?.message || "Inserare eșuată."); }
    finally { setBusyId(null); }
  }

  async function doRename() {
    if (!renaming) return;
    const { id, text } = renaming;
    setBusyId(id); setErr(null);
    try {
      const full = await fetchModel(id);
      const parts = renameParts(full.parts, text);
      if (!parts) { setErr("Numele nu poate fi gol."); return; }
      await api(`/studio/models/${id}`, { method: "PUT", body: JSON.stringify({ parts }) });
      setRenaming(null);
      await load();
    } catch (e: any) { setErr(e?.message || "Redenumire eșuată."); }
    finally { setBusyId(null); }
  }

  async function doDelete(m: ModelSummary) {
    if (!(await confirmAsync(`Ștergi „${m.name}”?`, "Modelul se șterge definitiv din contul tău."))) return;
    setBusyId(m.model_id); setErr(null);
    try {
      await api(`/studio/models/${m.model_id}`, { method: "DELETE" });
      setModels(list => list.filter(x => x.model_id !== m.model_id));
    } catch (e: any) { setErr(e?.message || "Ștergere eșuată."); }
    finally { setBusyId(null); }
  }

  async function doImport() {
    const parsed = looksLikeObj(importText) ? parseObj(importText) : parseModelFile(importText);
    if ("error" in parsed) { setImportMsg({ ok: false, text: parsed.error }); return; }
    setImporting(true); setImportMsg(null);
    try {
      // trimitem DOAR piesele; serverul le valideaza din nou si seteaza proprietarul = utilizatorul curent
      const r = await api("/studio/models", { method: "POST", body: JSON.stringify({ parts: parsed.parts }) });
      setImportMsg({ ok: true, text: `Importat: ${r?.model?.name ?? parsed.name} (${r?.model?.part_count ?? parsed.parts.length} piese).` });
      setImportText("");
      await load();
    } catch (e: any) { setImportMsg({ ok: false, text: e?.message || "Import eșuat." }); }
    finally { setImporting(false); }
  }

  // pe web putem citi direct un fisier; pe telefon se lipeste textul
  function pickFile() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".obj,.json,.txt";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > 2_000_000) { setImportMsg({ ok: false, text: "Fișierul e prea mare (max ~2 MB)." }); return; }
      setImportText(await file.text());
      setImportMsg(null);
    };
    input.click();
  }

  const shown = models.filter(m => matchesQuery(m.name, q));

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={st.root} edges={["top", "bottom"]}>
        <View style={st.header}>
          <Pressable onPress={onClose} testID="library-close"><MaterialCommunityIcons name="close" size={24} color={colors.onSurface} /></Pressable>
          <Text style={st.title}>Toolbox</Text>
          <Pressable onPress={onOpenShop} testID="library-open-shop" hitSlop={8}><Text style={st.link}>Shop & this game</Text></Pressable>
        </View>
        <View style={st.tabs}>
          {([["mine", "Mine"], ["materials", "Materials"], ["import", "Import"]] as const).map(([id, label]) => (
            <Pressable key={id} testID={`library-tab-${id}`} onPress={() => setTab(id)} style={[st.tab, tab === id && st.tabActive]}>
              <Text style={[st.tabText, tab === id && { color: colors.brand }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
        {err ? <Text testID="library-error" style={st.err}>{err}</Text> : null}

        {tab === "mine" && (
          <>
            <View style={st.searchRow}>
              <MaterialCommunityIcons name="magnify" size={18} color={colors.onSurface3} />
              <TextInput testID="library-search" value={q} onChangeText={setQ} placeholder="Search my models" placeholderTextColor={colors.onSurface3} autoCapitalize="none" style={st.searchInput} />
            </View>
            {loading ? <View style={st.center}><ActivityIndicator color={colors.brand} /></View> : (
              <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }} keyboardShouldPersistTaps="handled">
                {shown.length === 0 ? <Text style={st.empty}>{models.length === 0 ? "Nu ai modele. Creează unul în Model Studio sau importă unul." : "Niciun model găsit."}</Text> : null}
                {shown.map(m => {
                  const pv = previews[m.model_id];
                  const busy = busyId === m.model_id;
                  return (
                    <View key={m.model_id} style={st.card} testID={`library-model-${m.model_id}`}>
                      <View style={st.rowTop}>
                        {renaming?.id === m.model_id ? (
                          <TextInput testID="library-rename-input" autoFocus value={renaming.text} onChangeText={t => setRenaming({ id: m.model_id, text: t })} onSubmitEditing={doRename} maxLength={48} style={st.renameInput} />
                        ) : (
                          <View style={{ flex: 1 }}>
                            <Text style={st.name} numberOfLines={1}>{m.name}</Text>
                            <Text style={st.meta}>{m.part_count} piese</Text>
                          </View>
                        )}
                        {busy ? <ActivityIndicator color={colors.brand} /> : null}
                      </View>
                      {pv ? (
                        <View style={st.previewBox} testID={`library-preview-${m.model_id}`}>
                          {visible ? <ModelPreview parts={pv.parts} /> : null}
                          <View style={st.swatches}>{pv.colors.map(c => <View key={c} style={[st.dot, { backgroundColor: c }]} />)}</View>
                          <Text style={st.meta}>{Object.entries(pv.types).map(([t, n]) => `${n}× ${t}`).join(" · ") || "doar grupuri"}</Text>
                        </View>
                      ) : null}
                      <View style={st.actions}>
                        {renaming?.id === m.model_id ? (
                          <>
                            <Act testID="library-rename-save" icon="check" label="Save" onPress={doRename} disabled={busy} />
                            <Act testID="library-rename-cancel" icon="close" label="Cancel" onPress={() => setRenaming(null)} />
                          </>
                        ) : (
                          <>
                            <Act testID={`library-insert-${m.model_id}`} icon="plus-box-outline" label="Insert" onPress={() => doInsert(m)} disabled={busy} />
                            <Act testID={`library-preview-btn-${m.model_id}`} icon="eye-outline" label={pv ? "Hide" : "Preview"} onPress={() => togglePreview(m.model_id)} disabled={busy} />
                            <Act testID={`library-rename-btn-${m.model_id}`} icon="pencil-outline" label="Rename" onPress={() => setRenaming({ id: m.model_id, text: m.name })} disabled={busy} />
                            <Act testID={`library-export-${m.model_id}`} icon="export-variant" label="Export" onPress={() => doExport(m)} disabled={busy} />
                            <Act testID={`library-delete-${m.model_id}`} icon="trash-can-outline" label="Delete" danger onPress={() => doDelete(m)} disabled={busy} />
                          </>
                        )}
                      </View>
                    </View>
                  );
                })}
                <Text style={st.hint}>„Insert” pune piesele direct în scenă. Modelele cu mesh sau torus se publică întâi în Shop și se atașează din „Shop & this game”.</Text>
              </ScrollView>
            )}
          </>
        )}

        {tab === "materials" && (
          <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }}>
            <Text style={st.section}>OBIECTE {hasSelection ? "· se aplică pe selecție" : "· selectează un obiect în scenă"}</Text>
            {([undefined, ...SCENE_MATERIALS] as (SceneMaterial | undefined)[]).map(m => {
              const p = materialParams(m);
              return (
                <View key={m ?? "default"} style={st.matRow}>
                  <View style={[st.matBall, { backgroundColor: m === "neon" ? "#39ff14" : m === "metal" ? "#b0b8c0" : m === "glass" ? "#bfe6ff" : "#9aa0a6", opacity: m === "glass" ? 0.6 : 1 }]} />
                  <View style={{ flex: 1 }}>
                    <Text style={st.name}>{m ?? "default"}</Text>
                    <Text style={st.meta}>roughness {p.roughness} · metalness {p.metalness}{p.emissive ? " · emisiv" : ""}{m === "glass" ? " · semitransparent" : ""}</Text>
                  </View>
                  <Pressable testID={`library-mat-${m ?? "default"}`} disabled={!hasSelection} onPress={() => onApplyMaterial(m)} style={[st.applyBtn, !hasSelection && { opacity: 0.4 }]}>
                    <Text style={st.applyText}>Apply</Text>
                  </Pressable>
                </View>
              );
            })}
            <Text style={st.section}>TEREN {terrainExists ? "· devine materialul pensulei Paint" : "· creează întâi un teren"}</Text>
            {TERRAIN_MATERIALS.map((m, i) => (
              <View key={m} style={st.matRow}>
                <View style={[st.matBall, { backgroundColor: TERRAIN_COLORS[m] }]} />
                <View style={{ flex: 1 }}><Text style={st.name}>{m}</Text></View>
                <Pressable testID={`library-terrain-${m}`} disabled={!terrainExists} onPress={() => onPickTerrainMaterial(i)} style={[st.applyBtn, !terrainExists && { opacity: 0.4 }]}>
                  <Text style={st.applyText}>Paint</Text>
                </Pressable>
              </View>
            ))}
          </ScrollView>
        )}

        {tab === "import" && (
          <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }} keyboardShouldPersistTaps="handled">
            <Text style={st.hint}>Lipește conținutul unui fișier de model Astran (exportat din „Mine”) sau al unui fișier .obj (doar geometria, fără texturi). Se validează aici și apoi pe server (tip de piese, limite); modelul devine al tău.</Text>
            {Platform.OS === "web" ? (
              <Pressable testID="library-import-file" onPress={pickFile} style={[st.applyBtn, { alignSelf: "flex-start" }]}>
                <Text style={st.applyText}>Alege fișier (.obj / .json)</Text>
              </Pressable>
            ) : null}
            <TextInput testID="library-import-text" value={importText} onChangeText={setImportText} multiline placeholder='{"format":"astran-model","version":1,...}' placeholderTextColor={colors.onSurface3} autoCapitalize="none" autoCorrect={false} style={st.importInput} />
            <Pressable testID="library-import-run" disabled={importing || !importText.trim()} onPress={doImport} style={[st.importBtn, (importing || !importText.trim()) && { opacity: 0.5 }]}>
              {importing ? <ActivityIndicator color={colors.onBrand} /> : <Text style={st.importBtnText}>Validate & import</Text>}
            </Pressable>
            {importMsg ? <Text testID="library-import-msg" style={[st.msg, { color: importMsg.ok ? colors.brand : colors.error }]}>{importMsg.text}</Text> : null}
          </ScrollView>
        )}

        <Modal visible={!!exported} transparent animationType="fade" onRequestClose={() => setExported(null)}>
          <View style={st.backdrop}>
            <View style={st.sheet} testID="library-export-sheet">
              <Text style={st.name}>Export · {exported?.name}</Text>
              <TextInput testID="library-export-text" value={exported?.text ?? ""} editable={false} multiline selectTextOnFocus style={st.exportBox} />
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable testID="library-export-share" onPress={async () => { try { await Share.share({ message: exported!.text, title: exported!.name }); } catch { /* utilizatorul a inchis fereastra */ } }} style={[st.importBtn, { flex: 1 }]}>
                  <Text style={st.importBtnText}>Share / Copy</Text>
                </Pressable>
                <Pressable testID="library-export-close" onPress={() => setExported(null)} style={[st.applyBtn, { paddingHorizontal: 18, justifyContent: "center" }]}><Text style={st.applyText}>Close</Text></Pressable>
              </View>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </Modal>
  );
}

function Act({ icon, label, onPress, danger, disabled, testID }: { icon: string; label: string; onPress: () => void; danger?: boolean; disabled?: boolean; testID: string }) {
  return (
    <Pressable testID={testID} onPress={onPress} disabled={disabled} style={[st.act, disabled && { opacity: 0.5 }]}>
      <MaterialCommunityIcons name={icon as any} size={18} color={danger ? colors.error : colors.onSurface2} />
      <Text style={[st.actText, danger && { color: colors.error }]}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: spacing.md },
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 17 },
  link: { color: colors.brand, fontWeight: "700", fontSize: 12 },
  tabs: { flexDirection: "row", paddingHorizontal: spacing.md, gap: 8 },
  tab: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.border },
  tabActive: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  tabText: { color: colors.onSurface2, fontWeight: "700", fontSize: 13 },
  err: { color: colors.error, fontSize: 12, paddingHorizontal: spacing.md, paddingTop: 8 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8, margin: spacing.md, paddingHorizontal: 12, height: 40, backgroundColor: colors.surface3, borderRadius: radius.pill },
  searchInput: { flex: 1, color: colors.onSurface, fontSize: 14, paddingVertical: 0 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  empty: { color: colors.onSurface3, fontSize: 13, textAlign: "center", padding: 24 },
  card: { backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { color: colors.onSurface, fontWeight: "800", fontSize: 14 },
  meta: { color: colors.onSurface3, fontSize: 12 },
  hint: { color: colors.onSurface3, fontSize: 12, lineHeight: 17 },
  renameInput: { flex: 1, color: colors.onSurface, backgroundColor: colors.surface3, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6, fontSize: 14 },
  previewBox: { gap: 6, padding: 8, backgroundColor: colors.surface3, borderRadius: radius.sm },
  swatches: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 1, borderColor: colors.border },
  actions: { flexDirection: "row", gap: 6, flexWrap: "wrap" },
  act: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 38, paddingHorizontal: 10, backgroundColor: colors.surface3, borderRadius: radius.md },
  actText: { color: colors.onSurface2, fontSize: 12, fontWeight: "700" },
  section: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginTop: 8 },
  matRow: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 10 },
  matBall: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: colors.border },
  applyBtn: { backgroundColor: colors.surface3, borderRadius: radius.md, paddingHorizontal: 14, minHeight: 38, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.brand },
  applyText: { color: colors.brand, fontWeight: "800", fontSize: 12 },
  importInput: { minHeight: 160, maxHeight: 300, color: colors.onSurface, backgroundColor: colors.surface3, borderRadius: radius.md, padding: 12, fontSize: 12, fontFamily: "monospace", textAlignVertical: "top" },
  importBtn: { backgroundColor: colors.brand, borderRadius: radius.md, minHeight: 46, alignItems: "center", justifyContent: "center" },
  importBtnText: { color: colors.onBrand, fontWeight: "800", fontSize: 14 },
  msg: { fontSize: 13, fontWeight: "700" },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", padding: spacing.lg },
  sheet: { backgroundColor: colors.surface2, borderRadius: radius.lg, padding: spacing.lg, gap: 10 },
  exportBox: { maxHeight: 260, color: colors.onSurface2, backgroundColor: colors.surface3, borderRadius: radius.md, padding: 10, fontSize: 11, fontFamily: "monospace", textAlignVertical: "top" },
});
