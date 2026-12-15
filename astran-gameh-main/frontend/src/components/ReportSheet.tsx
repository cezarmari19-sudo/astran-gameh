import React, { useState } from "react";
import { Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useI18n } from "@/src/i18n";
import { modErr, ms } from "@/src/i18n/modStrings";
import { modApi, type Receipt, type ReportTarget } from "@/src/api/moderation";
import { Body, Btn, Card, Check, Chips, Input, KV, fmt } from "@/src/components/modUi";
import { colors, spacing } from "@/src/theme";

const CATS = ["harassment", "hate_speech", "violence", "sexual_content", "self_harm", "scam_fraud", "ip_infringement", "spam", "child_safety", "other"];

// Motivele pe tip de tinta (aceleasi coduri ca pe server: backend/astran_sandbox/report_intake.py, care le valideaza).
export const REASONS: Record<string, string[]> = {
  user: ["harassment_bullying", "offensive_language", "spam_scam", "sexual_content", "impersonation", "other"],
  group: ["deceptive_group", "harassment", "prohibited_content", "spam", "suspicious_activity", "other"],
  shop_item: ["inappropriate", "copyright", "fraud", "misleading_item", "spam", "other"],
};

// Raportare unificata: "incalca regulile" (POST /reports existent) SAU "notificare de continut ilegal" (Art. 16, POST /moderation/notices).
// Dupa trimitere afiseaza confirmarea de primire adusa de server (ID, data/ora, continut, cum urmaresti starea).
export default function ReportSheet({ visible, onClose, targetType, targetId }: { visible: boolean; onClose: () => void; targetType: ReportTarget; targetId: string }) {
  const { lang } = useI18n();
  const router = useRouter();
  const [kind, setKind] = useState<"rule" | "notice">("rule");
  const [category, setCategory] = useState("other");
  const [reason, setReason] = useState(""); const [details, setDetails] = useState("");
  const [explanation, setExplanation] = useState(""); const [legal, setLegal] = useState(""); const [location, setLocation] = useState("");
  const [name, setName] = useState(""); const [email, setEmail] = useState("");
  const [exempt, setExempt] = useState(false); const [good, setGood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  const [code, setCode] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const reasons = REASONS[targetType];

  const close = () => { setReceipt(null); setErr(null); setConfirming(false); onClose(); };
  const attach = async () => {
    setErr(null);
    try {
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.5, base64: true });
      const a = res.canceled ? null : res.assets[0];
      if (!a?.base64) return;
      if (a.base64.length > 2_000_000) { setErr(ms(lang, "rep_too_big")); return; }
      // pe web expo-image-picker intoarce fisierul original (poate fi PNG/WEBP): tipul se citeste din continut
      const mime = a.base64.startsWith("iVBOR") ? "image/png" : a.base64.startsWith("UklGR") ? "image/webp" : "image/jpeg";
      setFiles(f => [...f, `data:${mime};base64,${a.base64}`].slice(0, 3));
    } catch (e: any) { setErr(e?.message || "Error"); }
  };
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      if (kind === "rule") {
        const r = await modApi.report(reasons
          ? { target_type: targetType, target_id: targetId, reason: code, details: details.trim() || undefined, attachments: files.length ? files : undefined }
          : { target_type: targetType, target_id: targetId, reason: (reason.trim() || ms(lang, ("cat_" + category) as any)).slice(0, 100), details: details.trim() || undefined, category });
        setReceipt(r.receipt);
      } else {
        const r = await modApi.notice({
          target_type: targetType, target_id: targetId, category: category === "other" ? "illegal_content" : category, explanation,
          alleged_legal_basis: legal || undefined, content_location: location || undefined, reporter_name: name || undefined,
          reporter_email: email || undefined, identity_exempt: exempt, good_faith_declaration: good,
        });
        setReceipt(r.receipt);
      }
    } catch (e: any) { setErr(modErr(lang, e)); setConfirming(false); } finally { setBusy(false); }
  };
  const ready = kind === "rule" ? (!reasons || (!!code && (code !== "other" || details.trim().length >= 10))) : explanation.trim().length >= 30 && good && (exempt || (name.trim() && email.trim()));

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={close}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface }} edges={["top", "bottom"]}>
        <View style={{ flexDirection: "row", alignItems: "center", padding: spacing.md }}>
          <Pressable onPress={close} hitSlop={8} testID="report-close" style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}>
            <MaterialCommunityIcons name="close" size={24} color={colors.onSurface} />
          </Pressable>
          <Text style={{ flex: 1, textAlign: "center", color: colors.onSurface, fontWeight: "800", fontSize: 16 }}>{ms(lang, "rep_title")}</Text>
          <View style={{ width: 36 }} />
        </View>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
          <View style={{ width: "100%", maxWidth: 760, alignSelf: "center" }}>
            {receipt ? (
              <Card>
                <Text style={{ color: colors.success, fontWeight: "800", fontSize: 16, marginBottom: 10 }} testID="report-receipt-title">
                  {receipt.is_dsa_notice ? ms(lang, "rep_sent_notice_title") : ms(lang, "rep_sent_title")}
                </Text>
                <KV k={ms(lang, "rep_id")} v={receipt.report_id} />
                <KV k={ms(lang, "rep_received_at")} v={fmt(receipt.received_at)} />
                <KV k={ms(lang, "rep_reported_content")} v={receipt.reported_content.summary ?? receipt.reported_content.location} />
                <Body dim>{ms(lang, "rep_follow")}</Body>
                <View style={{ height: 12 }} />
                <Btn label={ms(lang, "rep_open_mine")} onPress={() => { close(); router.push("/moderation/reports"); }} testID="report-open-mine" />
                <Btn kind="ghost" label={ms(lang, "close")} onPress={close} />
              </Card>
            ) : (
              <>
                <Chips value={kind} onChange={(v) => { setKind(v); setConfirming(false); }} options={[{ value: "rule", label: ms(lang, "rep_kind_rule") }, { value: "notice", label: ms(lang, "rep_kind_notice") }]} />
                <Body dim>{kind === "rule" ? ms(lang, "rep_kind_rule_hint") : ms(lang, "rep_kind_notice_hint")}</Body>
                <View style={{ height: 12 }} />
                {kind === "rule" && reasons ? null : <Chips label={ms(lang, "rep_category")} value={category} onChange={setCategory} options={CATS.map(c => ({ value: c, label: ms(lang, ("cat_" + c) as any) }))} />}
                {kind === "rule" && reasons ? (
                  <>
                    <Chips label={ms(lang, "rep_pick_reason")} value={code} onChange={(v) => { setCode(v); setConfirming(false); }} options={reasons.map(c => ({ value: c, label: ms(lang, ("reason_" + c) as any) }))} />
                    <Input testID="report-details" label={ms(lang, "rep_extra")} value={details} onChangeText={setDetails} multiline maxLength={2000} />
                    {code === "other" ? <Body dim>{ms(lang, "rep_extra_required")}</Body> : null}
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
                      {files.map((uri, i) => (
                        <Pressable key={i} onPress={() => setFiles(f => f.filter((_, j) => j !== i))} accessibilityLabel={ms(lang, "rep_remove")} style={{ alignItems: "center" }}>
                          <Image source={{ uri }} style={{ width: 80, height: 80, borderRadius: 8 }} />
                          <Text style={{ color: colors.error, fontSize: 12, padding: 4 }}>{ms(lang, "rep_remove")}</Text>
                        </Pressable>
                      ))}
                    </View>
                    {files.length < 3 ? <Btn kind="ghost" label={ms(lang, "rep_attach")} onPress={attach} testID="report-attach" /> : null}
                  </>
                ) : kind === "rule" ? (
                  <>
                    <Input testID="report-reason" label={ms(lang, "rep_reason")} value={reason} onChangeText={setReason} maxLength={100} />
                    <Input testID="report-details" label={ms(lang, "rep_details")} value={details} onChangeText={setDetails} multiline maxLength={2000} />
                  </>
                ) : (
                  <>
                    <Input testID="notice-explanation" label={ms(lang, "rep_explanation")} value={explanation} onChangeText={setExplanation} multiline maxLength={4000} />
                    <Input label={ms(lang, "rep_legal_basis")} value={legal} onChangeText={setLegal} maxLength={500} />
                    <Input label={ms(lang, "rep_location")} value={location} onChangeText={setLocation} maxLength={500} />
                    {category === "child_safety" ? <Check checked={exempt} onToggle={() => setExempt(!exempt)} label={ms(lang, "rep_identity_exempt")} /> : null}
                    {!exempt || category !== "child_safety" ? (
                      <>
                        <Input testID="notice-name" label={ms(lang, "rep_name")} value={name} onChangeText={setName} maxLength={120} />
                        <Input testID="notice-email" label={ms(lang, "rep_email")} value={email} onChangeText={setEmail} keyboardType="email-address" maxLength={320} />
                      </>
                    ) : null}
                    <Check testID="notice-good-faith" checked={good} onToggle={() => setGood(!good)} label={ms(lang, "rep_good_faith")} />
                  </>
                )}
                {err ? <Text style={{ color: colors.error, marginBottom: 10 }} testID="report-error">{err}</Text> : null}
                {confirming ? (
                  <Card>
                    <Body bold>{ms(lang, "rep_confirm_title")}</Body>
                    {reasons && kind === "rule" ? <Body>{ms(lang, ("reason_" + code) as any)}</Body> : null}
                    <View style={{ height: 10 }} />
                    <Btn testID="report-confirm" label={ms(lang, "rep_confirm_send")} onPress={submit} disabled={busy || !ready} />
                    <Btn kind="ghost" label={ms(lang, "rep_back")} onPress={() => setConfirming(false)} disabled={busy} />
                  </Card>
                ) : <Btn testID="report-submit" label={ms(lang, "rep_submit")} onPress={() => { setErr(null); setConfirming(true); }} disabled={busy || !ready} />}
              </>
            )}
          </View>
        </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}
