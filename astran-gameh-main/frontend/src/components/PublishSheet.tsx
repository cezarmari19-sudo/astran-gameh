// frontend/src/components/PublishSheet.tsx
// Publish workflow: 1) verificarea proiectului (publishCheck.ts), 2) rezumatul setarilor, 3) Publish / Update / Unpublish,
// 4) status. Publicarea foloseste fluxul EXISTENT de salvare (PATCH /games/{id} cu is_public) - deci raman toate verificarile
// serverului (moderare, categorie de varsta, permisiuni); aici NU exista cale paralela. La publicare se face si un snapshot
// "Published" in istoricul de versiuni, ca sa poti reveni.
import React, { useMemo, useState } from "react";
import { View, Text, StyleSheet, Pressable, ScrollView, ActivityIndicator, Modal } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { colors, radius, spacing } from "@/src/theme";
import { checkProject, PublishInput, PublishIssue } from "@/src/studio/publishCheck";

type Props = {
  visible: boolean;
  onClose: () => void;
  input: PublishInput;
  title: string;
  isPublished: boolean;                          // starea de pe server
  hasUnsaved: boolean;
  onPublish: () => Promise<string | null>;       // null = reusit, altfel mesajul de eroare
  onUnpublish: () => Promise<string | null>;
  onFix: (fix: NonNullable<PublishIssue["fix"]>) => void;
  onSaveAs: () => void;
};

const ICON = { error: "close-circle", warning: "alert", info: "information-outline" } as const;

export default function PublishSheet({ visible, onClose, input, title, isPublished, hasUnsaved, onPublish, onUnpublish, onFix, onSaveAs }: Props) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const check = useMemo(() => checkProject(input), [input]);

  async function run(fn: () => Promise<string | null>, success: string) {
    setBusy(true); setMsg(null);
    const e = await fn();
    setBusy(false);
    setMsg(e ? { ok: false, text: e } : { ok: true, text: success });
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={st.root} edges={["top", "bottom"]}>
        <View style={st.header}>
          <Pressable onPress={onClose} testID="publish-close"><MaterialCommunityIcons name="close" size={24} color={colors.onSurface} /></Pressable>
          <Text style={st.title}>Publish</Text>
          <View style={{ width: 24 }} />
        </View>
        <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.md }}>
          <View style={st.statusBox} testID="publish-status">
            <MaterialCommunityIcons name={isPublished ? "earth" : "lock-outline"} size={22} color={isPublished ? colors.brand : colors.onSurface2} />
            <View style={{ flex: 1 }}>
              <Text style={st.name}>{title.trim() || "Joc fără nume"}</Text>
              <Text style={st.meta}>{isPublished ? "Publicat (vizibil jucătorilor)" : "Privat (doar tu îl vezi)"}{hasUnsaved ? " · ai modificări nesalvate" : ""}</Text>
            </View>
          </View>

          <Text style={st.section}>VERIFICARE · {check.errors} erori · {check.warnings} avertismente</Text>
          {check.issues.length === 0 ? <Text style={st.ok}>Totul arată bine.</Text> : null}
          {check.issues.map(i => (
            <Pressable key={i.id} testID={`publish-issue-${i.id}`} disabled={!i.fix} onPress={() => { if (i.fix) { onFix(i.fix); } }} style={st.issue}>
              <MaterialCommunityIcons name={ICON[i.severity] as any} size={20} color={i.severity === "error" ? colors.error : i.severity === "warning" ? colors.warning : colors.onSurface3} />
              <Text style={[st.issueText, i.severity === "error" && { color: colors.error }]}>{i.message}</Text>
              {i.fix ? <MaterialCommunityIcons name="chevron-right" size={18} color={colors.onSurface3} /> : null}
            </Pressable>
          ))}

          {msg ? <Text testID="publish-msg" style={[st.msg, { color: msg.ok ? colors.brand : colors.error }]}>{msg.text}</Text> : null}

          <Pressable testID="publish-run" disabled={busy || !check.canPublish} onPress={() => run(onPublish, isPublished ? "Jocul publicat a fost actualizat." : "Jocul a fost publicat.")} style={[st.primary, (busy || !check.canPublish) && { opacity: 0.5 }]}>
            {busy ? <ActivityIndicator color={colors.onBrand} /> : <Text style={st.primaryText}>{isPublished ? "Update published game" : "Publish"}</Text>}
          </Pressable>
          {!check.canPublish ? <Text style={st.hint}>Rezolvă erorile de mai sus ca să poți publica.</Text> : null}
          {isPublished ? (
            <Pressable testID="publish-unpublish" disabled={busy} onPress={() => run(onUnpublish, "Jocul e acum privat.")} style={[st.secondary, busy && { opacity: 0.5 }]}>
              <Text style={st.secondaryText}>Make private (unpublish)</Text>
            </Pressable>
          ) : null}
          <Pressable testID="publish-save-as" disabled={busy} onPress={onSaveAs} style={st.secondary}>
            <MaterialCommunityIcons name="content-copy" size={18} color={colors.onSurface2} />
            <Text style={st.secondaryText}>Save as new game</Text>
          </Pressable>
          <Text style={st.hint}>Publicarea salvează jocul și trece prin aceleași verificări ca la Save (moderare, categorie de vârstă, permisiuni). „Save as new game” deschide ecranul de creare cu o copie a scenei și a codului; îți ceri o parolă nouă pentru proiect.</Text>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: spacing.md },
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 17 },
  statusBox: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 14 },
  name: { color: colors.onSurface, fontWeight: "800", fontSize: 15 },
  meta: { color: colors.onSurface3, fontSize: 12, marginTop: 2 },
  section: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5 },
  ok: { color: colors.brand, fontSize: 13, fontWeight: "700" },
  issue: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, backgroundColor: colors.surface2, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 8 },
  issueText: { flex: 1, color: colors.onSurface2, fontSize: 13, lineHeight: 18 },
  msg: { fontSize: 13, fontWeight: "700" },
  primary: { backgroundColor: colors.brand, borderRadius: radius.md, minHeight: 50, alignItems: "center", justifyContent: "center" },
  primaryText: { color: colors.onBrand, fontWeight: "800", fontSize: 15 },
  secondary: { flexDirection: "row", gap: 8, backgroundColor: colors.surface3, borderRadius: radius.md, minHeight: 46, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border },
  secondaryText: { color: colors.onSurface2, fontWeight: "700", fontSize: 14 },
  hint: { color: colors.onSurface3, fontSize: 11, lineHeight: 16 },
});
