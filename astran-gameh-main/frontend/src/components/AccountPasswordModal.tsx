import React, { useCallback, useRef, useState } from "react";
import { Modal, View, Text, TextInput, Pressable, StyleSheet, KeyboardAvoidingView, Platform } from "react-native";
import { colors, radius, spacing } from "@/src/theme";
import { useI18n } from "@/src/i18n";

// Community 16+: un utilizator de 16-17 ani VERIFICAT trebuie sa reintroduca parola contului la transferuri, cumparari in Shop si
// plati. 18+ nu. Clientul NU decide cine are nevoie de parola: trimite cererea normal, iar daca serverul raspunde 403
// `account_password_required` / `account_password_incorrect`, cerem parola si reincercam (vezi withAccountPassword).
export function AccountPasswordModal({ visible, wrong, onSubmit, onCancel }: {
  visible: boolean; wrong: boolean; onSubmit: (pw: string) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [pw, setPw] = useState("");
  const submit = () => { if (!pw) return; const v = pw; setPw(""); onSubmit(v); };
  const cancel = () => { setPw(""); onCancel(); };
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={cancel}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.backdrop}>
        <View style={styles.card} testID="account-password-modal">
          <Text style={styles.title}>{t("account_password_title")}</Text>
          <Text style={styles.body}>{t("account_password_body")}</Text>
          <TextInput
            testID="account-password-input" value={pw} onChangeText={setPw} secureTextEntry autoCapitalize="none" autoCorrect={false}
            placeholder={t("account_password_placeholder")} placeholderTextColor={colors.onSurface3} style={styles.input} onSubmitEditing={submit}
          />
          {wrong ? <Text style={styles.err} testID="account-password-wrong">{t("account_password_wrong")}</Text> : null}
          <View style={styles.row}>
            <Pressable onPress={cancel} style={[styles.btn, styles.btnGhost]} testID="account-password-cancel"><Text style={styles.btnGhostText}>{t("cancel")}</Text></Pressable>
            <Pressable onPress={submit} style={[styles.btn, styles.btnPrimary]} testID="account-password-confirm"><Text style={styles.btnPrimaryText}>{t("account_password_confirm")}</Text></Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function useAccountPassword() {
  const [open, setOpen] = useState(false);
  const [wrong, setWrong] = useState(false);
  const resolver = useRef<((v: string | null) => void) | null>(null);
  const ask = useCallback((wasWrong: boolean = false) => new Promise<string | null>((resolve) => {
    resolver.current = resolve; setWrong(wasWrong); setOpen(true);
  }), []);
  const finish = (v: string | null) => { setOpen(false); const r = resolver.current; resolver.current = null; r?.(v); };
  const element = <AccountPasswordModal visible={open} wrong={wrong} onSubmit={(v) => finish(v)} onCancel={() => finish(null)} />;
  return { ask, element };
}

// Ruleaza `run`; daca serverul cere parola contului, o cere utilizatorului si reincearca (max 3 ori). Anulare => arunca eroarea originala.
export async function withAccountPassword<T>(run: (accountPassword?: string) => Promise<T>, ask: (wasWrong?: boolean) => Promise<string | null>): Promise<T> {
  let pw: string | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await run(pw);
    } catch (e: any) {
      const code = e?.code;
      if (e?.status === 403 && (code === "account_password_required" || code === "account_password_incorrect")) {
        const next = await ask(code === "account_password_incorrect");
        if (next === null) throw e;
        pw = next;
        continue;
      }
      throw e;
    }
  }
  throw new Error("account_password_failed");
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", padding: spacing.lg },
  card: { backgroundColor: colors.surface2, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm },
  title: { color: colors.onSurface, fontSize: 18, fontWeight: "700" },
  body: { color: colors.onSurface2, fontSize: 14 },
  input: { backgroundColor: colors.surface3, color: colors.onSurface, borderRadius: radius.md, padding: spacing.md },
  err: { color: colors.error, fontSize: 13 },
  row: { flexDirection: "row", justifyContent: "flex-end", gap: spacing.sm, marginTop: spacing.sm },
  btn: { paddingVertical: 10, paddingHorizontal: 18, borderRadius: radius.md },
  btnGhost: { backgroundColor: "transparent" }, btnGhostText: { color: colors.onSurface2, fontWeight: "600" },
  btnPrimary: { backgroundColor: colors.brand }, btnPrimaryText: { color: colors.onBrand, fontWeight: "700" },
});
