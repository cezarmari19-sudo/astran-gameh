// frontend/src/components/ChangeLog.tsx
// Activitatea jocului (colaborare asincrona): cine a schimbat ce si cand. Date din GET /sandbox/games/{id}/changes (backend:
// changelog.py) - doar rezumate (numar de obiecte / fisiere, setari schimbate), fara continut si fara nume de fisiere.
// Vizibil proprietarului si editorilor.
import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, Pressable, ScrollView, ActivityIndicator, Modal } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { colors, radius, spacing } from "@/src/theme";

type Change = { change_id: string; kind: "scene" | "files" | "settings" | "publish" | "restore" | "version"; summary: string; created_at: string; user: string; mine: boolean };
const ICON: Record<Change["kind"], string> = {
  scene: "cube-outline", files: "file-code-outline", settings: "cog-outline", publish: "rocket-launch-outline", restore: "backup-restore", version: "content-save-outline",
};

export default function ChangeLog({ visible, gameId, onClose }: { visible: boolean; gameId: string | null; onClose: () => void }) {
  const [rows, setRows] = useState<Change[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!gameId) return;
    setLoading(true); setErr(null);
    try {
      const r = await api(`/sandbox/games/${gameId}/changes?limit=100`);
      setRows(Array.isArray(r?.changes) ? r.changes : []);
    } catch (e: any) { setErr(e?.message || "Nu am putut încărca activitatea."); }
    finally { setLoading(false); }
  }, [gameId]);
  useEffect(() => { if (visible) load(); }, [visible, load]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={st.root} edges={["top", "bottom"]}>
        <View style={st.header}>
          <Pressable onPress={onClose} testID="changes-close"><MaterialCommunityIcons name="close" size={24} color={colors.onSurface} /></Pressable>
          <Text style={st.title}>Activity</Text>
          <Pressable onPress={load} testID="changes-refresh" hitSlop={8}><MaterialCommunityIcons name="refresh" size={22} color={colors.brand} /></Pressable>
        </View>
        <Text style={st.hint}>Cine a modificat jocul și când. Se văd doar rezumate (câte obiecte sau fișiere), nu conținutul.</Text>
        {err ? <Text testID="changes-error" style={st.err}>{err}</Text> : null}
        {loading ? <View style={st.center}><ActivityIndicator color={colors.brand} /></View> : (
          <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }}>
            {rows.length === 0 && !err ? <Text style={st.empty}>Nicio modificare înregistrată încă.</Text> : null}
            {rows.map(c => (
              <View key={c.change_id} style={st.card} testID={`change-${c.change_id}`}>
                <MaterialCommunityIcons name={(ICON[c.kind] ?? "circle-small") as any} size={20} color={c.kind === "publish" ? colors.brand : colors.onSurface2} />
                <View style={{ flex: 1 }}>
                  <Text style={st.who}>{c.mine ? "You" : c.user}</Text>
                  <Text style={st.what}>{c.summary}</Text>
                  <Text style={st.when}>{c.created_at ? new Date(c.created_at).toLocaleString() : ""}</Text>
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
  hint: { color: colors.onSurface3, fontSize: 12, paddingHorizontal: spacing.md },
  err: { color: colors.error, fontSize: 12, padding: spacing.md },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  empty: { color: colors.onSurface3, textAlign: "center", padding: 24 },
  card: { flexDirection: "row", gap: 12, alignItems: "flex-start", backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 12 },
  who: { color: colors.onSurface, fontWeight: "800", fontSize: 13 },
  what: { color: colors.onSurface2, fontSize: 13, marginTop: 2 },
  when: { color: colors.onSurface3, fontSize: 11, marginTop: 4 },
});
