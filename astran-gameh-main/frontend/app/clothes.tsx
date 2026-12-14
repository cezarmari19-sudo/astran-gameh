import React, { useCallback, useEffect, useState } from "react";
import { View, Text, Pressable, FlatList, ActivityIndicator, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Image } from "expo-image";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { CheckoutSheet } from "@/src/components/CheckoutSheet";
import { useAccountPassword, withAccountPassword } from "@/src/components/AccountPasswordModal";
import SellerInfoCard from "@/src/components/SellerInfoCard";
import { useI18n } from "@/src/i18n";
import { colors, radius, spacing } from "@/src/theme";

export default function ClothesStore() {
  const router = useRouter();
  const { lang } = useI18n();
  const L = (ro: string, en: string) => (lang === "ro" ? ro : en);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<any>(null);
  const pw = useAccountPassword();

  const load = useCallback(async () => {
    try {
      const r: any = await api("/clothes/items");
      setItems(r.items || []);
    } catch (e: any) {
      setErr(e?.message || "Error");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function buy(item: any, checkoutId: string | null) {
    setBusy(item.item_id);
    setErr(null);
    try {
      const res: any = await withAccountPassword((password) => api(`/clothes/items/${item.item_id}/buy`, {
        method: "POST",
        body: JSON.stringify({ ...(checkoutId ? { checkout_id: checkoutId } : {}), ...(password ? { account_password: password } : {}) }),
      }), pw.ask);
      await load();
      if (res?.order?.order_id) router.push(`/order/${res.order.order_id}` as any);
    } catch (e: any) {
      setErr(e?.message || L("Cumpărarea a eșuat", "Purchase failed"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <SafeAreaView style={s.root}>
      <View style={s.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} testID="clothes-back">
          <MaterialCommunityIcons name="chevron-left" size={28} color={colors.onSurface} />
        </Pressable>
        <Text style={s.title}>{L("Magazin de haine", "Clothing store")}</Text>
        <View style={{ width: 28 }} />
      </View>
      {err ? <Text style={s.err}>{err}</Text> : null}
      {loading ? <ActivityIndicator style={{ marginTop: spacing.xl }} /> : (
        <FlatList
          data={items}
          numColumns={2}
          keyExtractor={(i) => i.item_id}
          contentContainerStyle={{ padding: spacing.sm }}
          ListEmptyComponent={<Text style={s.empty}>{L("Nu există încă haine publicate.", "No clothes published yet.")}</Text>}
          renderItem={({ item }) => (
            <View style={s.card}>
              {item.thumbnail_url
                ? <Image source={{ uri: item.thumbnail_url }} style={s.thumb} contentFit="cover" />
                : <View style={[s.thumb, s.noThumb]}><MaterialCommunityIcons name="tshirt-crew" size={48} color={colors.onSurface} /></View>}
              <Text style={s.name} numberOfLines={1}>{item.name}</Text>
              <Text style={s.sub} numberOfLines={1}>@{item.owner_username}</Text>
              {item.price > 0 && item.seller ? <SellerInfoCard seller={item.seller} /> : null}
              <Pressable
                style={[s.btn, (item.owned || busy) && { opacity: 0.5 }]}
                disabled={item.owned || !!busy}
                testID={`buy-${item.item_id}`}
                onPress={() => (item.price > 0 ? setCheckout(item) : buy(item, null))}
              >
                <Text style={s.btnText}>
                  {item.owned ? L("Deținut", "Owned") : busy === item.item_id ? "…" : item.price > 0 ? `${item.price} Astrans` : L("Gratuit", "Free")}
                </Text>
              </Pressable>
            </View>
          )}
        />
      )}
      {checkout ? (
        <CheckoutSheet visible productType="clothes_item" productId={checkout.item_id}
          onClose={() => setCheckout(null)}
          onConfirmed={(id) => { const it = checkout; setCheckout(null); buy(it, id); }} />
      ) : null}
      {pw.element}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", padding: spacing.md },
  title: { flex: 1, textAlign: "center", color: colors.onSurface, fontSize: 16, fontWeight: "800" },
  err: { color: "#ff6b6b", paddingHorizontal: spacing.lg },
  empty: { color: colors.onSurface, textAlign: "center", marginTop: spacing.xl },
  card: { width: "50%", padding: spacing.sm },
  thumb: { width: "100%", aspectRatio: 1, borderRadius: radius.md },
  noThumb: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#8884" },
  name: { color: colors.onSurface, fontWeight: "700", marginTop: spacing.xs },
  sub: { color: colors.onSurface, opacity: 0.6, fontSize: 12 },
  btn: { marginTop: spacing.sm, minHeight: 44, borderRadius: radius.md, backgroundColor: "#2f6bff", alignItems: "center", justifyContent: "center" },
  btnText: { color: "#fff", fontWeight: "800" },
});
