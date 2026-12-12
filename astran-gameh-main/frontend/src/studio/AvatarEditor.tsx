// frontend/src/studio/AvatarEditor.tsx
// Avatar Editor = personalizarea PERSONAJULUI JOCULUI (modelul ales la "Player Character"), nu a avatarului personal al jucatorului.
// Marime generala + proportii pe axe, culoarea fiecarei piese, piese ascunse si pana la 8 accesorii (cube / sphere / cylinder / cone
// atasate unei piese). Modelul original NU se modifica: configuratia se salveaza cu jocul (player_character_config) si se aplica la
// randare in Play. Previzualizarea e o vedere SCHEMATICA din fata (proportii, culori, accesorii), nu o randare 3D.
import React, { useEffect, useState } from "react";
import { View, Text, Pressable, ScrollView, StyleSheet, Modal, ActivityIndicator, LayoutChangeEvent } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { colors, radius, spacing } from "@/src/theme";
import { normalizeParts } from "@/src/studio3d/modelTypes";
import {
  CharacterConfig, AccessoryType, ACCESSORY_TYPES, MAX_ACCESSORIES, patchGlobal, setPartColor, toggleHidden, addAccessory,
  updateAccessory, removeAccessory, frontView,
} from "@/src/studio/characterConfig";

type Props = { visible: boolean; onClose: () => void; gameId: string | null; config: CharacterConfig; onChange: (c: CharacterConfig) => void; newId: () => string };
const PALETTE = ["#ffffff", "#9e9e9e", "#212121", "#ff3366", "#ff9500", "#ffd500", "#00ff66", "#00e5ff", "#b266ff", "#5d4037"];

export default function AvatarEditor({ visible, onClose, gameId, config, onChange, newId }: Props) {
  const [parts, setParts] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [partId, setPartId] = useState<string | null>(null);
  const [accId, setAccId] = useState<string | null>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });

  useEffect(() => {
    if (!visible || !gameId) return;
    let alive = true;
    setLoading(true); setErr(null);
    api(`/games/${gameId}/player-character`)
      .then(r => { if (alive) setParts(normalizeParts(r?.parts ?? [])); })
      .catch(e => { if (alive) setErr(e?.message || "Nu am putut încărca personajul. Salvează jocul după ce alegi personajul, apoi redeschide editorul."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [visible, gameId]);

  const view = frontView(parts, config);
  const spanX = Math.max(0.5, view.maxX - view.minX), spanY = Math.max(0.5, view.maxY - view.minY);
  const unit = area.w > 0 ? Math.min((area.w * 0.8) / spanX, (area.h * 0.9) / spanY) : 0;
  const toX = (x: number) => area.w / 2 + (x - (view.minX + view.maxX) / 2) * unit;
  const toY = (y: number) => area.h * 0.95 - (y - view.minY) * unit;     // y creste in sus; baza modelului jos
  const part = parts.find(p => p.id === partId) ?? null;
  const acc = (config.accessories ?? []).find(a => a.id === accId) ?? null;
  const set = (c: CharacterConfig) => onChange(c);
  const onLayout = (e: LayoutChangeEvent) => setArea({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
  const addAcc = (type: AccessoryType) => {
    const id = `a${newId()}`;
    const parent = part?.id ?? parts.find(p => p.parent === null)?.id;
    set(addAccessory(config, { id, type, parent, x: 0, y: 0.5, z: 0, sx: 0.4, sy: 0.4, sz: 0.4, color: "#ff3366" }));
    setAccId(id);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={st.root} edges={["top", "bottom"]}>
        <View style={st.header}>
          <Pressable onPress={onClose} testID="avatar-close"><MaterialCommunityIcons name="close" size={24} color={colors.onSurface} /></Pressable>
          <Text style={st.title}>Customize character</Text>
          <Pressable testID="avatar-reset" onPress={() => { set({}); setAccId(null); }} hitSlop={8}><Text style={st.link}>Reset</Text></Pressable>
        </View>
        {err ? <Text testID="avatar-error" style={st.err}>{err}</Text> : null}
        {loading ? <View style={st.center}><ActivityIndicator color={colors.brand} /></View> : (
          <>
            <View style={st.canvas} onLayout={onLayout} testID="avatar-preview">
              {unit > 0 && view.items.map(it => {
                const w = Math.max(2, it.w * unit), h = Math.max(2, it.h * unit);
                return (
                  <Pressable key={it.id} onPress={() => { if (it.accessory) { setAccId(it.id.slice(4)); } else { setPartId(it.id); setAccId(null); } }}
                    style={{ position: "absolute", left: toX(it.cx) - w / 2, top: toY(it.cy) - h / 2, width: w, height: h, backgroundColor: it.color,
                      borderRadius: it.type === "sphere" ? Math.min(w, h) / 2 : it.type === "cylinder" ? Math.min(w, h) / 4 : 2,
                      borderWidth: it.accessory ? 2 : (partId === it.id ? 2 : 0), borderColor: it.accessory ? "#22d3ee" : "#ffffff", opacity: 0.95 }} />
                );
              })}
              {parts.length === 0 && !err ? <Text style={st.hint}>Modelul nu are piese de afișat.</Text> : null}
            </View>
            <Text style={st.note}>Previzualizare schematică din față (proporții, culori, accesorii). Modelul original nu se modifică.</Text>

            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: spacing.md, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
              <Label>SIZE & PROPORTIONS</Label>
              <Stepper label="SIZE" testID="avatar-scale" value={config.scale ?? 1} step={0.1} onChange={v => set(patchGlobal(config, { scale: v }))} />
              <Stepper label="WIDTH (X)" testID="avatar-sx" value={config.sx ?? 1} step={0.1} onChange={v => set(patchGlobal(config, { sx: v }))} />
              <Stepper label="HEIGHT (Y)" testID="avatar-sy" value={config.sy ?? 1} step={0.1} onChange={v => set(patchGlobal(config, { sy: v }))} />
              <Stepper label="DEPTH (Z)" testID="avatar-sz" value={config.sz ?? 1} step={0.1} onChange={v => set(patchGlobal(config, { sz: v }))} />
              <Text style={st.hint}>Colțul de coliziune pe verticală urmează înălțimea; raza orizontală rămâne cea implicită.</Text>

              <Label>PARTS · atinge o piesă</Label>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.row}>
                {parts.map(p => (
                  <Pressable key={p.id} testID={`avatar-part-${p.id}`} onPress={() => { setPartId(p.id); setAccId(null); }} style={[st.chip, partId === p.id && st.chipOn, config.hidden?.includes(p.id) && { opacity: 0.45 }]}>
                    <Text style={st.chipText} numberOfLines={1}>{p.name}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              {part && (
                <>
                  <Label>COLOR · {part.name}</Label>
                  {part.type === "group" ? <Text style={st.hint}>Un grup nu are culoare proprie; alege una dintre piesele lui.</Text> : (
                    <Colors testID="avatar-color" value={config.colors?.[part.id] ?? part.color} onPick={c => set(setPartColor(config, part.id, c))} />
                  )}
                  <View style={[st.row, { marginTop: 8 }]}>
                    <Pressable testID="avatar-hide" onPress={() => set(toggleHidden(config, part.id))} style={[st.chip, config.hidden?.includes(part.id) && st.chipOn]}>
                      <Text style={st.chipText}>{config.hidden?.includes(part.id) ? "Hidden — show" : "Hide part"}</Text>
                    </Pressable>
                    {config.colors?.[part.id] ? <Pressable testID="avatar-color-reset" onPress={() => set(setPartColor(config, part.id, null))} style={st.chip}><Text style={st.chipText}>Original color</Text></Pressable> : null}
                  </View>
                </>
              )}

              <Label>ACCESSORIES {(config.accessories ?? []).length}/{MAX_ACCESSORIES} · se atașează piesei selectate</Label>
              <View style={st.row}>
                {ACCESSORY_TYPES.map(t => (
                  <Pressable key={t} testID={`avatar-add-${t}`} disabled={(config.accessories ?? []).length >= MAX_ACCESSORIES} onPress={() => addAcc(t)} style={[st.chip, (config.accessories ?? []).length >= MAX_ACCESSORIES && { opacity: 0.4 }]}>
                    <Text style={st.chipText}>+ {t}</Text>
                  </Pressable>
                ))}
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.row}>
                {(config.accessories ?? []).map(a => (
                  <Pressable key={a.id} testID={`avatar-acc-${a.id}`} onPress={() => setAccId(a.id)} style={[st.chip, accId === a.id && st.chipOn]}><Text style={st.chipText}>{a.type}</Text></Pressable>
                ))}
              </ScrollView>
              {acc && (
                <>
                  <Text style={st.hint}>Poziția și mărimea sunt relative la piesa-părinte ({acc.parent ?? "rădăcină"}) și se scalează cu ea.</Text>
                  <Stepper label="X" testID="avatar-acc-x" value={acc.x} step={0.1} onChange={v => set(updateAccessory(config, acc.id, { x: v }))} />
                  <Stepper label="Y" testID="avatar-acc-y" value={acc.y} step={0.1} onChange={v => set(updateAccessory(config, acc.id, { y: v }))} />
                  <Stepper label="Z" testID="avatar-acc-z" value={acc.z} step={0.1} onChange={v => set(updateAccessory(config, acc.id, { z: v }))} />
                  <Stepper label="WIDTH" testID="avatar-acc-sx" value={acc.sx} step={0.05} onChange={v => set(updateAccessory(config, acc.id, { sx: v }))} />
                  <Stepper label="HEIGHT" testID="avatar-acc-sy" value={acc.sy} step={0.05} onChange={v => set(updateAccessory(config, acc.id, { sy: v }))} />
                  <Stepper label="DEPTH" testID="avatar-acc-sz" value={acc.sz} step={0.05} onChange={v => set(updateAccessory(config, acc.id, { sz: v }))} />
                  <Colors testID="avatar-acc-color" value={acc.color} onPick={c => set(updateAccessory(config, acc.id, { color: c }))} />
                  <Pressable testID="avatar-acc-delete" onPress={() => { set(removeAccessory(config, acc.id)); setAccId(null); }} style={[st.chip, { marginTop: 8, alignSelf: "flex-start" }]}>
                    <Text style={[st.chipText, { color: colors.error }]}>Delete accessory</Text>
                  </Pressable>
                </>
              )}
            </ScrollView>
          </>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const Label = ({ children }: { children: React.ReactNode }) => <Text style={st.label}>{children}</Text>;
function Colors({ value, onPick, testID }: { value: string; onPick: (c: string) => void; testID: string }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.row}>
      {PALETTE.map(c => (
        <Pressable key={c} testID={`${testID}-${c.slice(1)}`} onPress={() => onPick(c)} style={[st.swatchBtn, value.toLowerCase() === c && { borderColor: colors.brand }]}>
          <View style={[st.swatch, { backgroundColor: c }]} />
        </Pressable>
      ))}
    </ScrollView>
  );
}
function Stepper({ label, value, step, onChange, testID }: { label: string; value: number; step: number; onChange: (v: number) => void; testID: string }) {
  return (
    <View style={st.stepRow}>
      <Text style={[st.label, { flex: 1, marginTop: 0 }]}>{label}</Text>
      <Pressable testID={`${testID}-minus`} onPress={() => onChange(Math.round((value - step) * 100) / 100)} style={st.stepBtn} hitSlop={6}><Text style={st.stepText}>−</Text></Pressable>
      <Text testID={`${testID}-value`} style={st.value}>{value.toFixed(2)}</Text>
      <Pressable testID={`${testID}-plus`} onPress={() => onChange(Math.round((value + step) * 100) / 100)} style={st.stepBtn} hitSlop={6}><Text style={st.stepText}>+</Text></Pressable>
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: spacing.md },
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 17 },
  link: { color: colors.brand, fontWeight: "700", fontSize: 13 },
  err: { color: colors.error, fontSize: 12, padding: spacing.md },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  canvas: { height: 230, marginHorizontal: spacing.md, backgroundColor: "#0b0d10", borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: "hidden" },
  note: { color: colors.onSurface3, fontSize: 11, paddingHorizontal: spacing.md, paddingTop: 4 },
  hint: { color: colors.onSurface3, fontSize: 12, lineHeight: 17, marginTop: 6 },
  label: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginTop: 14, marginBottom: 4 },
  row: { gap: 6, flexDirection: "row", alignItems: "center", paddingVertical: 2 },
  chip: { minHeight: 36, paddingHorizontal: 12, justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, maxWidth: 160 },
  chipOn: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  chipText: { color: colors.onSurface2, fontSize: 12, fontWeight: "700" },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  stepBtn: { width: 40, height: 36, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.sm },
  stepText: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  value: { color: colors.onSurface, fontSize: 14, fontWeight: "700", minWidth: 52, textAlign: "center" },
  swatchBtn: { padding: 3, borderRadius: 20, borderWidth: 2, borderColor: "transparent" },
  swatch: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: colors.border },
});
