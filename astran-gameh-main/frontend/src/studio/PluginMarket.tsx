// frontend/src/studio/PluginMarket.tsx
// Piata de plugin-uri facute de alti utilizatori. Browse: cauti, citesti DESCRIEREA, PERMISIUNILE si CODUL, instalezi (copie in lista
// ta) sau RAPORTEZI prin formularul DSA al platformei (ReportSheet: raportare de regula SAU notificare de continut ilegal Art. 16,
// cu confirmare de primire). Review (doar personalul de moderare, verificat si pe server): aprobarea e o actiune simpla; respingerea
// si suspendarea sunt DECIZII DSA (autorul primeste motivarea si poate face plangere). Un plugin nu devine public pana nu e aprobat.
import React, { useCallback, useEffect, useState } from "react";
import { View, Text, TextInput, Pressable, ScrollView, StyleSheet, Modal, ActivityIndicator, Platform } from "react-native";
import { showDialog } from "@/src/studio/dialog";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { useAuth } from "@/src/context/AuthContext";
import { colors, radius, spacing } from "@/src/theme";
import { PLUGIN_PERMISSIONS } from "@/src/studio/pluginOps";
import ReportSheet from "@/src/components/ReportSheet";

type Listing = { listing_id: string; plugin_id: string; name: string; description: string; permissions: string[]; version: number; author: string; installs: number; status: string; source?: string; review?: { note?: string; decision?: string } | null };
type Props = { visible: boolean; onClose: () => void; onInstalled: () => void };

const permLabel = (id: string) => PLUGIN_PERMISSIONS.find(p => p.id === id)?.label ?? id;
const risky = (perms: string[]) => perms.includes("scene.delete");

function confirmAsync(title: string, message: string, ok: string): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(typeof window !== "undefined" && window.confirm(`${title}\n${message}`));
  return new Promise(res => showDialog(title, message, [
    { text: "Cancel", style: "cancel", onPress: () => res(false) }, { text: ok, onPress: () => res(true) },
  ], { cancelable: true, onDismiss: () => res(false) }));
}

export default function PluginMarket({ visible, onClose, onInstalled }: Props) {
  const { user } = useAuth();
  const isStaff = !!(user?.is_platform_admin || (user as any)?.is_moderator);   // serverul verifica oricum rolul la fiecare cerere
  const [tab, setTab] = useState<"browse" | "queue">("browse");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Listing[]>([]);
  const [detail, setDetail] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [category, setCategory] = useState("other");   // categoria DSA a deciziei (respingere / suspendare)
  const [reporting, setReporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      if (tab === "browse") { const r = await api(`/sandbox/market/plugins?query=${encodeURIComponent(q.trim())}`); setRows(r?.plugins ?? []); }
      else { const r = await api("/sandbox/market/admin/queue?status=pending"); setRows(r?.listings ?? []); }
    } catch (e: any) { setErr(e?.message || "Nu am putut încărca lista."); }
    finally { setLoading(false); }
  }, [tab, q]);
  useEffect(() => { if (visible) { setDetail(null); setOk(null); load(); } }, [visible, tab]); // eslint-disable-line react-hooks/exhaustive-deps

  async function open(id: string) {
    setBusy(true); setErr(null); setNote(""); setCategory("other");
    try { const r = await api(`/sandbox/market/plugins/${id}`); setDetail(r.plugin); }
    catch (e: any) { setErr(e?.message || "Plugin indisponibil."); }
    finally { setBusy(false); }
  }

  async function install(l: Listing) {
    const perms = l.permissions.length ? l.permissions.map(permLabel).join("\n• ") : "niciuna (doar citește scena)";
    const go = await confirmAsync(`Instalezi „${l.name}”?`, `De la ${l.author}. Permisiuni cerute:\n• ${perms}\n\nRulează izolat și nu modifică nimic fără să apeși Apply. Primești o copie; autorul nu o poate schimba ulterior.`, "Install");
    if (!go) return;
    setBusy(true); setErr(null);
    try { await api(`/sandbox/market/plugins/${l.listing_id}/install`, { method: "POST" }); setOk(`Instalat: ${l.name}. Îl găsești în „Plugins”.`); setDetail(null); onInstalled(); }
    catch (e: any) { setErr(e?.message || "Instalarea a eșuat."); }
    finally { setBusy(false); }
  }

  async function review(l: Listing, decision: "approve" | "reject" | "suspend") {
    setBusy(true); setErr(null);
    try {
      await api(`/sandbox/market/admin/listings/${l.listing_id}/review`, { method: "POST", body: JSON.stringify({ decision, note, category }) });
      setOk(`${decision === "approve" ? "Aprobat" : decision === "reject" ? "Respins (decizie DSA trimisă autorului)" : "Suspendat (decizie DSA trimisă autorului)"}: ${l.name}`); setDetail(null); await load();
    } catch (e: any) { setErr(e?.message || "Acțiunea a eșuat."); }
    finally { setBusy(false); }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={st.root} edges={["top", "bottom"]}>
        <View style={st.header}>
          <Pressable onPress={detail ? () => { setDetail(null); setErr(null); } : onClose} testID="market-close">
            <MaterialCommunityIcons name={detail ? "arrow-left" : "close"} size={24} color={colors.onSurface} />
          </Pressable>
          <Text style={st.title}>{detail ? detail.name : "Plugin market"}</Text>
          <View style={{ width: 24 }} />
        </View>
        {!detail && (
          <View style={st.tabs}>
            {([["browse", "Browse"], ...(isStaff ? [["queue", "Review"]] : [])] as [typeof tab, string][]).map(([id, label]) => (
              <Pressable key={id} testID={`market-tab-${id}`} onPress={() => setTab(id)} style={[st.chip, tab === id && st.chipOn]}><Text style={[st.chipText, tab === id && { color: colors.brand }]}>{label}</Text></Pressable>
            ))}
          </View>
        )}
        {err ? <Text testID="market-error" style={st.err}>{err}</Text> : null}
        {ok ? <Text testID="market-ok" style={st.ok}>{ok}</Text> : null}

        {detail ? (
          <ScrollView contentContainerStyle={{ padding: spacing.md, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
            <Text style={st.meta}>de {detail.author} · v{detail.version} · {detail.installs} instalări · {detail.status}</Text>
            {detail.description ? <Text style={st.desc}>{detail.description}</Text> : null}
            <Text style={st.label}>PERMISIUNI</Text>
            {detail.permissions.length === 0 ? <Text style={st.meta}>Niciuna: doar citește scena.</Text> : detail.permissions.map(p => (
              <Text key={p} style={[st.perm, p === "scene.delete" && { color: colors.warning }]}>{p === "scene.delete" ? "⚠ " : "• "}{permLabel(p)}</Text>
            ))}
            {risky(detail.permissions) ? <Text style={st.hint}>Acest plugin poate șterge obiecte (după ce apeși Apply; poți anula cu Undo).</Text> : null}
            <Text style={st.label}>COD SURSĂ · citește înainte să instalezi</Text>
            <TextInput testID="market-source" value={detail.source ?? ""} editable={false} multiline selectTextOnFocus style={st.source} />
            {detail.review?.note ? <Text style={st.hint}>Notă review: {detail.review.note}</Text> : null}

            {tab === "browse" && detail.status === "approved" && (
              <>
                <Pressable testID="market-install" disabled={busy} onPress={() => install(detail)} style={[st.primary, busy && { opacity: 0.5 }]}>{busy ? <ActivityIndicator color={colors.onBrand} /> : <Text style={st.primaryText}>Install</Text>}</Pressable>
                <Pressable testID="market-report" onPress={() => setReporting(true)} style={st.secondary}><Text style={st.secondaryText}>Report this plugin</Text></Pressable>
                <Text style={st.hint}>Raportarea merge prin formularul DSA al platformei: primești confirmare de primire și poți urmări starea.</Text>
                {reporting ? <ReportSheet visible targetType="plugin" targetId={detail.listing_id} onClose={() => setReporting(false)} /> : null}
              </>
            )}
            {isStaff && tab === "queue" && (
              <>
                <Text style={st.label}>DECIZIE · respingerea și suspendarea sunt decizii DSA: autorul primește motivarea (min. 10 caractere) și poate face plângere</Text>
                <TextInput testID="market-note" value={note} onChangeText={setNote} placeholder="Motivare (vizibilă autorului)" placeholderTextColor={colors.onSurface3} maxLength={500} multiline style={st.input} />
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingTop: 8 }}>
                  {["other", "illegal_content", "child_safety", "scam_fraud", "spam", "ip_infringement", "harassment", "violence"].map(c => (
                    <Pressable key={c} testID={`market-cat-${c}`} onPress={() => setCategory(c)} style={[st.chip, category === c && st.chipOn]}><Text style={[st.chipText, category === c && { color: colors.brand }]}>{c}</Text></Pressable>
                  ))}
                </ScrollView>
                <View style={st.row}>
                  {detail.status === "pending" ? <Pressable testID="market-approve" disabled={busy} onPress={() => review(detail, "approve")} style={st.primarySmall}><Text style={st.primaryText}>Approve</Text></Pressable> : null}
                  {detail.status === "pending" ? <Pressable testID="market-reject" disabled={busy || note.trim().length < 10} onPress={() => review(detail, "reject")} style={[st.secondary, (busy || note.trim().length < 10) && { opacity: 0.5 }]}><Text style={[st.secondaryText, { color: colors.error }]}>Reject</Text></Pressable> : null}
                  {detail.status === "approved" ? <Pressable testID="market-suspend" disabled={busy || note.trim().length < 10} onPress={() => review(detail, "suspend")} style={[st.secondary, (busy || note.trim().length < 10) && { opacity: 0.5 }]}><Text style={[st.secondaryText, { color: colors.error }]}>Suspend</Text></Pressable> : null}
                </View>
              </>
            )}
          </ScrollView>
        ) : loading ? <View style={st.center}><ActivityIndicator color={colors.brand} /></View> : (
          <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }} keyboardShouldPersistTaps="handled">
            {tab === "browse" && (
              <View style={st.search}>
                <MaterialCommunityIcons name="magnify" size={18} color={colors.onSurface3} />
                <TextInput testID="market-search" value={q} onChangeText={setQ} onSubmitEditing={load} returnKeyType="search" placeholder="Caută plugin-uri" placeholderTextColor={colors.onSurface3} autoCapitalize="none" style={st.searchInput} />
              </View>
            )}
            {rows.length === 0 ? <Text style={st.empty}>{tab === "browse" ? "Niciun plugin publicat încă." : "Nimic în așteptare."}</Text> : null}
            {rows.map(l => (
              <Pressable key={l.listing_id} testID={`market-item-${l.listing_id}`} onPress={() => open(l.listing_id)} style={st.card}>
                <Text style={st.name}>{l.name}</Text>
                <Text style={st.meta}>de {l.author} · v{l.version} · {l.installs} instalări</Text>
                {l.description ? <Text style={st.desc} numberOfLines={2}>{l.description}</Text> : null}
                <Text style={[st.meta, risky(l.permissions) && { color: colors.warning }]}>{l.permissions.length ? l.permissions.join(" · ") : "doar citește"}{risky(l.permissions) ? "  ⚠ poate șterge" : ""}</Text>
              </Pressable>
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
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 17, flex: 1, textAlign: "center", marginHorizontal: 8 },
  tabs: { flexDirection: "row", gap: 8, paddingHorizontal: spacing.md },
  chip: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.border },
  chipOn: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  chipText: { color: colors.onSurface2, fontWeight: "700", fontSize: 13 },
  err: { color: colors.error, fontSize: 12, padding: spacing.md },
  ok: { color: colors.brand, fontSize: 12, fontWeight: "700", padding: spacing.md },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  empty: { color: colors.onSurface3, textAlign: "center", padding: 24 },
  search: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, height: 42, backgroundColor: colors.surface3, borderRadius: radius.pill },
  searchInput: { flex: 1, color: colors.onSurface, fontSize: 14, paddingVertical: 0 },
  card: { backgroundColor: colors.surface2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 4 },
  name: { color: colors.onSurface, fontWeight: "800", fontSize: 15 },
  meta: { color: colors.onSurface3, fontSize: 12 },
  desc: { color: colors.onSurface2, fontSize: 13, lineHeight: 18 },
  label: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginTop: 16, marginBottom: 4 },
  perm: { color: colors.onSurface2, fontSize: 13, marginTop: 2 },
  hint: { color: colors.onSurface3, fontSize: 12, lineHeight: 17, marginTop: 8 },
  source: { maxHeight: 280, color: colors.onSurface2, backgroundColor: colors.surface3, borderRadius: radius.md, padding: 10, fontSize: 11, fontFamily: "monospace", textAlignVertical: "top" },
  input: { color: colors.onSurface, backgroundColor: colors.surface3, borderRadius: radius.sm, padding: 10, fontSize: 13, minHeight: 60, textAlignVertical: "top" },
  row: { flexDirection: "row", gap: 8, marginTop: 10, flexWrap: "wrap" },
  primary: { backgroundColor: colors.brand, borderRadius: radius.md, minHeight: 48, alignItems: "center", justifyContent: "center", marginTop: 16 },
  primarySmall: { backgroundColor: colors.brand, borderRadius: radius.md, minHeight: 42, paddingHorizontal: 18, alignItems: "center", justifyContent: "center" },
  primaryText: { color: colors.onBrand, fontWeight: "800", fontSize: 14 },
  secondary: { minHeight: 42, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, marginTop: 8 },
  secondaryText: { color: colors.onSurface2, fontWeight: "700", fontSize: 13 },
});
