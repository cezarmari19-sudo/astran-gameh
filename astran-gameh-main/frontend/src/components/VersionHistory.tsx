// frontend/src/components/VersionHistory.tsx
// Istoricul de versiuni al jocului (backend: versions.py, doar proprietarul). Un snapshot = scena + codul SALVATE pe server.
// "Save version" salveaza intai (daca ai modificari), apoi face snapshot-ul. "Restore" readuce scena + codul, dupa ce
// serverul isi face singur un snapshot "Before restore", deci orice restaurare se poate anula tot din aceasta lista.
import React, { useCallback, useEffect, useState } from "react";
import { showDialog } from "@/src/studio/dialog";
import { View, Text, TextInput, StyleSheet, Pressable, ScrollView, ActivityIndicator, Modal, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { colors, radius, spacing } from "@/src/theme";

type Version = { version_id: string; kind: "manual" | "publish" | "restore"; label: string; rev: number; created_at: string; object_count: number; file_count: number; has_terrain: boolean };
export type RestoredState = { scene: any; files: any[]; folders: string[]; rev: number; scene_rev?: number };

type Props = {
  visible: boolean;
  gameId: string | null;
  onClose: () => void;
  hasUnsaved: () => boolean;
  onSave: () => Promise<boolean>;                 // salveaza jocul; true = reusit
  onRestored: (r: RestoredState) => void;
};

const KIND_LABEL: Record<Version["kind"], string> = { manual: "Saved", publish: "Published", restore: "Before restore" };
const KIND_ICON: Record<Version["kind"], string> = { manual: "content-save-outline", publish: "rocket-launch-outline", restore: "undo-variant" };

function confirmAsync(title: string, message: string, ok: string): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(typeof window !== "undefined" && window.confirm(`${title}\n${message}`));
  return new Promise(res => showDialog(title, message, [
    { text: "Cancel", style: "cancel", onPress: () => res(false) },
    { text: ok, style: "destructive", onPress: () => res(true) },
  ], { cancelable: true, onDismiss: () => res(false) }));
}

export default function VersionHistory({ visible, gameId, onClose, hasUnsaved, onSave, onRestored }: Props) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [max, setMax] = useState(30);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [label, setLabel] = useState("");

  const load = useCallback(async () => {
    if (!gameId) return;
    setLoading(true); setErr(null);
    try {
      const r = await api(`/sandbox/games/${gameId}/versions`);
      setVersions(Array.isArray(r?.versions) ? r.versions : []);
      if (typeof r?.max_versions === "number") setMax(r.max_versions);
    } catch (e: any) { setErr(e?.message || "Nu am putut încărca istoricul."); }
    finally { setLoading(false); }
  }, [gameId]);
  useEffect(() => { if (visible) { setOk(null); load(); } }, [visible, load]);

  async function saveVersion() {
    if (!gameId) return;
    setBusy("new"); setErr(null); setOk(null);
    try {
      if (hasUnsaved() && !(await onSave())) { setErr("Salvarea jocului a eșuat, versiunea nu a fost creată."); return; }
      await api(`/sandbox/games/${gameId}/versions`, { method: "POST", body: JSON.stringify({ label: label.trim() || undefined, kind: "manual" }) });
      setLabel(""); setOk("Versiune salvată."); await load();
    } catch (e: any) { setErr(e?.message || "Nu am putut salva versiunea."); }
    finally { setBusy(null); }
  }

  async function restore(v: Version) {
    if (!gameId) return;
    const go = await confirmAsync(`Restaurezi „${v.label}”?`, "Scena și codul salvate acum sunt înlocuite cu cele din această versiune. Starea curentă se păstrează ca versiune „Before restore”, deci poți reveni. Modificările nesalvate din editor se pierd.", "Restore");
    if (!go) return;
    setBusy(v.version_id); setErr(null); setOk(null);
    try {
      const r = await api(`/sandbox/games/${gameId}/versions/${v.version_id}/restore`, { method: "POST" });
      onRestored({ scene: r.scene, files: r.files ?? [], folders: r.folders ?? [], rev: typeof r.rev === "number" ? r.rev : 0, scene_rev: typeof r.scene_rev === "number" ? r.scene_rev : undefined });
      setOk(`Restaurat: ${v.label}`); await load();
    } catch (e: any) { setErr(e?.message || "Restaurarea a eșuat."); }
    finally { setBusy(null); }
  }

  async function remove(v: Version) {
    if (!gameId || !(await confirmAsync(`Ștergi „${v.label}”?`, "Versiunea se șterge definitiv din istoric.", "Delete"))) return;
    setBusy(v.version_id); setErr(null);
    try { await api(`/sandbox/games/${gameId}/versions/${v.version_id}`, { method: "DELETE" }); setVersions(l => l.filter(x => x.version_id !== v.version_id)); }
    catch (e: any) { setErr(e?.message || "Ștergerea a eșuat."); }
    finally { setBusy(null); }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={st.root} edges={["top", "bottom"]}>
        <View style={st.header}>
          <Pressable onPress={onClose} testID="versions-close"><MaterialCommunityIcons name="close" size={24} color={colors.onSurface} /></Pressable>
          <Text style={st.title}>Version history</Text>
          <View style={{ width: 24 }} />
        </View>
        <View style={st.newBox}>
          <TextInput testID="versions-label" value={label} onChangeText={setLabel} placeholder="Etichetă (opțional), ex. „înainte de boss”" placeholderTextColor={colors.onSurface3} maxLength={80} style={st.input} />
          <Pressable testID="versions-save" disabled={busy !== null} onPress={saveVersion} style={[st.saveBtn, busy !== null && { opacity: 0.6 }]}>
            {busy === "new" ? <ActivityIndicator color={colors.onBrand} /> : <Text style={st.saveText}>Save version</Text>}
          </Pressable>
          <Text style={st.hint}>Se salvează jocul (dacă ai modificări) și se face un snapshot al scenei și codului. Într-un joc public, salvarea face modificările live. Se păstrează ultimele {max} versiuni.</Text>
        </View>
        {err ? <Text testID="versions-error" style={st.err}>{err}</Text> : null}
        {ok ? <Text testID="versions-ok" style={st.ok}>{ok}</Text> : null}
        {loading ? <View style={st.center}><ActivityIndicator color={colors.brand} /></View> : (
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }}>
            {versions.length === 0 ? <Text style={st.empty}>Încă nu există versiuni.</Text> : null}
            {versions.map(v => (
              <View key={v.version_id} style={st.card} testID={`version-${v.version_id}`}>
                <View style={st.rowTop}>
                  <MaterialCommunityIcons name={KIND_ICON[v.kind] as any} size={20} color={v.kind === "publish" ? colors.brand : colors.onSurface2} />
                  <View style={{ flex: 1 }}>
                    <Text style={st.name} numberOfLines={1}>{v.label}</Text>
                    <Text style={st.meta}>{KIND_LABEL[v.kind]} · {v.created_at ? new Date(v.created_at).toLocaleString() : ""}</Text>
                    <Text style={st.meta}>{v.object_count} obiecte · {v.file_count} fișiere{v.has_terrain ? " · teren" : ""}</Text>
                  </View>
                  {busy === v.version_id ? <ActivityIndicator color={colors.brand} /> : null}
                </View>
                <View style={st.actions}>
                  <Pressable testID={`version-restore-${v.version_id}`} disabled={busy !== null} onPress={() => restore(v)} style={[st.act, busy !== null && { opacity: 0.5 }]}>
                    <MaterialCommunityIcons name="backup-restore" size={18} color={colors.brand} /><Text style={[st.actText, { color: colors.brand }]}>Restore</Text>
                  </Pressable>
                  <Pressable testID={`version-delete-${v.version_id}`} disabled={busy !== null} onPress={() => remove(v)} style={[st.act, busy !== null && { opacity: 0.5 }]}>
                    <MaterialCommunityIcons name="trash-can-outline" size={18} color={colors.error} /><Text style={[st.actText, { color: colors.error }]}>Delete</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: spacing.md },
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 17 },
  newBox: { paddingHorizontal: spacing.md, gap: 8 },
  input: { color: colors.onSurface, backgroundColor: colors.surface3, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  saveBtn: { backgroundColor: colors.brand, borderRadius: radius.md, minHeight: 46, alignItems: "center", justifyContent: "center" },
  saveText: { color: colors.onBrand, fontWeight: "800", fontSize: 14 },
  hint: { color: colors.onSurface3, fontSize: 11, lineHeight: 16 },
  err: { color: colors.error, fontSize: 12, padding: spacing.md },
  ok: { color: colors.brand, fontSize: 12, fontWeight: "700", padding: spacing.md },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  empty: { color: colors.onSurface3, textAlign: "center", padding: 24 },
  card: { backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { color: colors.onSurface, fontWeight: "800", fontSize: 14 },
  meta: { color: colors.onSurface3, fontSize: 12 },
  actions: { flexDirection: "row", gap: 8 },
  act: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 40, paddingHorizontal: 14, backgroundColor: colors.surface3, borderRadius: radius.md },
  actText: { fontSize: 13, fontWeight: "700" },
});
