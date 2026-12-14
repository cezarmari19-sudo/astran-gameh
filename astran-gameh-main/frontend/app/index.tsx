import React, { useEffect } from "react";
import { View, Text, ActivityIndicator, StyleSheet, Platform } from "react-native";
import { Redirect, useRouter } from "expo-router";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { useAuth } from "@/src/context/AuthContext";
import { parseLoginLink } from "@/src/auth/loginLink";
import { useI18n } from "@/src/i18n";
import { PrimaryButton } from "@/src/components/ui";
import { colors, spacing } from "@/src/theme";

WebBrowser.maybeCompleteAuthSession();

export default function Index() {
  const { user, loading, connectionError, refresh, loginWithLink } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const [retrying, setRetrying] = React.useState(false);

  useEffect(() => {
    const handle = (url: string | null) => {
      loginWithLink(url).catch((e: any) => {
        // cont Google nou fara acceptare: nu s-a creat nimic; cerem acceptarea pe ecranul de login
        if (e?.code === "consent_required") router.replace("/(auth)/login?google_consent=1");
      });
    };
    if (Platform.OS === "web" && typeof window !== "undefined") {
      const href = window.location.href;
      if (parseLoginLink(href)) {
        // scoatem imediat parametrii din bara de adrese / istoric, indiferent de rezultat
        try {
          const url = new URL(href);
          url.hash = "";
          url.searchParams.delete("session_id");
          url.searchParams.delete("login_state");
          window.history.replaceState(window.history.state, "", url.toString());
        } catch {}
        handle(href);
      }
      return;
    }
    Linking.getInitialURL().then(handle);
    const sub = Linking.addEventListener("url", ({ url }) => handle(url));
    return () => sub.remove();
  }, [loginWithLink, router]);

  if (loading) {
    return (
      <View style={styles.center} testID="app-loading">
        <ActivityIndicator size="large" color={colors.brand} />
      </View>
    );
  }

  // Token salvat, dar serverul nu raspunde: NU trimitem utilizatorul la login (ar crede ca a fost
  // deconectat) - aratam un ecran cu "Incearca din nou".
  if (!user && connectionError) {
    return (
      <View style={styles.center} testID="app-server-down">
        <Text style={styles.title}>{t("server_unreachable_title")}</Text>
        <Text style={styles.body}>{t("server_unreachable_body")}</Text>
        <View style={{ marginTop: spacing.lg, alignSelf: "stretch" }}>
          <PrimaryButton
            testID="app-retry"
            label={retrying ? "..." : t("try_again")}
            disabled={retrying}
            onPress={async () => { setRetrying(true); try { await refresh(); } finally { setRetrying(false); } }}
          />
        </View>
      </View>
    );
  }

  if (!user) return <Redirect href="/(auth)/login" />;
  return <Redirect href="/(tabs)" />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface, padding: spacing.xl },
  title: { color: colors.onSurface, fontSize: 18, fontWeight: "800", textAlign: "center" },
  body: { color: colors.onSurface3, fontSize: 13, textAlign: "center", marginTop: 8 },
});