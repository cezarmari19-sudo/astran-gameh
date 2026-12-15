import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, Pressable, ScrollView, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useI18n } from "@/src/i18n";
import { useAuth } from "@/src/context/AuthContext";
import { api } from "@/src/api/client";
import ReportSheet from "@/src/components/ReportSheet";
import { ms } from "@/src/i18n/modStrings";
import { PrimaryButton, SecondaryButton } from "@/src/components/ui";
import { colors, radius, spacing } from "@/src/theme";
import { errorKey, friendRequestErrorKey } from "@/src/dm/dmStore";

type Relation = "none" | "friend" | "outgoing" | "incoming";

// Profil public minimal (creatorul unui joc, un prieten de pe ecranul principal). Serverul decide tot ce tine de contact.
export default function UserProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { t, lang } = useI18n();
  const { user: me } = useAuth();
  const [profile, setProfile] = useState<any>(null);
  const [relation, setRelation] = useState<Relation>("none");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reporting, setReporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const [u, f, r] = await Promise.all([api(`/users/${encodeURIComponent(String(id))}`), api("/friends"), api("/friends/requests")]);
      const has = (list: any[] | undefined) => (list || []).some((x) => x.user_id === id);
      setProfile(u.user);
      setRelation(has(f.friends) ? "friend" : has(r.outgoing) ? "outgoing" : has(r.incoming) ? "incoming" : "none");
    } catch {
      setFailed(true);
    }
    setLoading(false);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function sendOrAccept(path: "/friends/request" | "/friends/accept") {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(path, { method: "POST", body: JSON.stringify({ target_user_id: id }) });
      await load();
    } catch (e: any) {
      setNotice(t(friendRequestErrorKey(e?.code, e?.status)));
    }
    setBusy(false);
  }

  async function openChat() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const r = await api("/dm/open", { method: "POST", body: JSON.stringify({ friend_id: id }) });
      router.push({
        pathname: "/dm/[id]",
        params: { id: r.conversation_id, fid: String(id), name: profile.display_name || profile.username, username: profile.username, avatar: profile.avatar_url || "" },
      });
    } catch (e: any) {
      setNotice(t(errorKey(e?.code, e?.status)));
    }
    setBusy(false);
  }

  const name = profile?.display_name || profile?.username || "";
  const self = me?.user_id === id;

  return (
    <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
      <Pressable testID="user-back" onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)"))} style={styles.back}>
        <MaterialCommunityIcons name="arrow-left" size={24} color={colors.onSurface} />
      </Pressable>
      {loading ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={colors.brand} />
      ) : failed || !profile ? (
        <View style={styles.center}>
          <Text style={styles.muted}>{lang === "ro" ? "Profilul nu a putut fi încărcat." : "Could not load the profile."}</Text>
          <PrimaryButton label={t("try_again")} onPress={load} testID="user-retry" />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.center}>
          <View style={styles.avatar}><Text style={styles.avatarText}>{(name || "?")[0].toUpperCase()}</Text></View>
          <Text style={styles.name} testID="user-name">{name}</Text>
          <Text style={styles.muted}>@{profile.username}</Text>
          {self ? null : relation === "friend" ? (
            <PrimaryButton label={t("messages")} icon="message-outline" onPress={openChat} disabled={busy} testID="user-message" />
          ) : relation === "outgoing" ? (
            <Text style={styles.muted} testID="user-pending">{lang === "ro" ? "Cerere trimisă" : "Request sent"}</Text>
          ) : profile.contact_restricted ? (
            <Text style={styles.muted} testID="user-restricted">{t("friend_request_restricted")}</Text>
          ) : relation === "incoming" ? (
            <PrimaryButton label={t("accept")} onPress={() => sendOrAccept("/friends/accept")} disabled={busy} testID="user-accept" />
          ) : (
            <PrimaryButton label={t("add_friend")} icon="account-plus-outline" onPress={() => sendOrAccept("/friends/request")} disabled={busy} testID="user-add" />
          )}
          {notice ? <Text style={styles.error}>{notice}</Text> : null}
          {self ? null : <SecondaryButton label={ms(lang, "report_user")} icon="flag-outline" onPress={() => setReporting(true)} testID="user-report" />}
          {reporting ? <ReportSheet visible targetType="user" targetId={String(id)} onClose={() => setReporting(false)} /> : null}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  back: { padding: spacing.lg, alignSelf: "flex-start" },
  center: { alignItems: "center", padding: spacing.xl, gap: 12 },
  avatar: { width: 96, height: 96, borderRadius: radius.lg, backgroundColor: colors.surface3, alignItems: "center", justifyContent: "center" },
  avatarText: { color: colors.onSurface, fontSize: 36, fontWeight: "800" },
  name: { color: colors.onSurface, fontSize: 20, fontWeight: "800" },
  muted: { color: colors.onSurface3, textAlign: "center" },
  error: { color: colors.error, textAlign: "center" },
});
