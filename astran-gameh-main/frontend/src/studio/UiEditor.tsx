// frontend/src/studio/UiEditor.tsx
// UI Editor: construiesti interfata jocului FARA cod. Adaugi Frame / Text / Button / Icon, alegi ancora (grila 3x3), offset,
// dimensiune, culori, transparenta, font, parinte (frame), ordine, vizibilitate la pornire si, pentru butoane, o actiune
// (arata / ascunde / comuta un element, respawn, iesire). Previzualizare pe mai multe rezolutii (aceeasi randare ca in Play).
// Toate modificarile trec prin onChange() => scene.ui => salvare + Undo/Redo. NU exista legare de scripturi Luau: runtime-ul
// nu are canal de evenimente de intrare (vezi raportul).
import React, { useEffect, useState } from "react";
import { View, Text, TextInput, Pressable, ScrollView, StyleSheet, Modal, LayoutChangeEvent } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { colors, radius, spacing } from "@/src/theme";
import UiRender from "@/src/play/UiRender";
import {
  UiElement, UiType, UiAction, RESOLUTIONS, newElement, addElement, updateElement, removeElement, duplicateElement,
  reorderElement, reparentElement, anchorPreset, descendantIds, initialHidden, UI_MAX_ELEMENTS,
} from "@/src/studio/uiLayout";

type Props = { visible: boolean; onClose: () => void; elements: UiElement[]; onChange: (next: UiElement[]) => void; newId: () => string };

const PALETTE = ["#ffffff", "#1f2937", "#000000", "#2563eb", "#16a34a", "#dc2626", "#f59e0b", "#7c3aed"];
const ICON_RE = /^[a-z0-9]+(-[a-z0-9]+){0,5}$/;
const ADD: { type: UiType; icon: string; label: string }[] = [
  { type: "frame", icon: "card-outline", label: "Frame" }, { type: "text", icon: "format-text", label: "Text" },
  { type: "button", icon: "gesture-tap-button", label: "Button" }, { type: "icon", icon: "star-outline", label: "Icon" },
];
const ACTIONS: { kind: UiAction["kind"]; label: string }[] = [
  { kind: "none", label: "None" }, { kind: "toggle", label: "Toggle" }, { kind: "show", label: "Show" }, { kind: "hide", label: "Hide" },
  { kind: "respawn", label: "Respawn" }, { kind: "leave", label: "Leave game" },
];

export default function UiEditor({ visible, onClose, elements, onChange, newId }: Props) {
  const [selId, setSelId] = useState<string | null>(null);
  const [resIdx, setResIdx] = useState(0);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [nameText, setNameText] = useState("");
  const [textText, setTextText] = useState("");
  const [iconText, setIconText] = useState("");

  const sel = elements.find(e => e.id === selId) ?? null;
  useEffect(() => { if (selId && !elements.some(e => e.id === selId)) setSelId(null); }, [elements, selId]);
  useEffect(() => { setNameText(sel?.name ?? ""); setTextText(sel?.text ?? ""); setIconText(sel?.icon ?? ""); }, [selId, sel?.name, sel?.text, sel?.icon]);

  const res = RESOLUTIONS[resIdx];
  const scale = area.w > 0 && area.h > 0 ? Math.min(area.w / res.w, area.h / res.h, 1) : 0.4;
  const patch = (p: Partial<UiElement>) => { if (sel) onChange(updateElement(elements, sel.id, p)); };
  const add = (type: UiType) => {
    if (elements.length >= UI_MAX_ELEMENTS) return;
    const id = `ui_${newId()}`;
    const base = newElement(type, id);
    onChange(addElement(elements, selId && elements.find(e => e.id === selId)?.type === "frame" ? { ...base, parentId: selId, ax: 0.5, ay: 0.5 } : base));
    setSelId(id);
  };
  const frames = elements.filter(e => e.type === "frame" && (!sel || !descendantIds(elements, sel.id).has(e.id)));
  const others = elements.filter(e => !sel || e.id !== sel.id);
  const hiddenAtStart = initialHidden(elements);
  const onLayout = (e: LayoutChangeEvent) => setArea({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={st.root} edges={["top", "bottom"]}>
        <View style={st.header}>
          <Pressable onPress={onClose} testID="ui-close"><MaterialCommunityIcons name="close" size={24} color={colors.onSurface} /></Pressable>
          <Text style={st.title}>UI Editor</Text>
          <Text style={st.count}>{elements.length}/{UI_MAX_ELEMENTS}</Text>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={st.row}>
          {RESOLUTIONS.map((r, i) => (
            <Pressable key={r.id} testID={`ui-res-${r.id}`} onPress={() => setResIdx(i)} style={[st.chip, i === resIdx && st.chipOn]}>
              <Text style={[st.chipText, i === resIdx && { color: colors.brand }]}>{r.label} {r.w}×{r.h}</Text>
            </Pressable>
          ))}
        </ScrollView>

        <View style={st.canvasArea} onLayout={onLayout}>
          {scale > 0 && (
            <View style={{ width: res.w * scale, height: res.h * scale, overflow: "hidden", borderWidth: 1, borderColor: colors.border, backgroundColor: "#0b0d10" }}>
              <View style={{ width: res.w, height: res.h, transform: [{ translateX: -(res.w * (1 - scale)) / 2 }, { translateY: -(res.h * (1 - scale)) / 2 }, { scale }] }}>
                <UiRender elements={elements} width={res.w} height={res.h} hidden={hiddenAtStart} editor={{ selectedId: selId, onSelect: setSelId }} />
              </View>
            </View>
          )}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={st.row} keyboardShouldPersistTaps="handled">
          {ADD.map(a => (
            <Pressable key={a.type} testID={`ui-add-${a.type}`} onPress={() => add(a.type)} style={st.addBtn}>
              <MaterialCommunityIcons name={a.icon as any} size={20} color={colors.brand} /><Text style={st.addText}>{a.label}</Text>
            </Pressable>
          ))}
          {elements.map(e => (
            <Pressable key={e.id} testID={`ui-pick-${e.id}`} onPress={() => setSelId(e.id)} style={[st.chip, selId === e.id && st.chipOn]}>
              <Text style={[st.chipText, selId === e.id && { color: colors.brand }]} numberOfLines={1}>{e.name}</Text>
            </Pressable>
          ))}
        </ScrollView>

        <ScrollView style={st.inspector} contentContainerStyle={{ padding: spacing.md, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          {!sel ? <Text style={st.hint}>{elements.length === 0 ? "Adaugă un element cu butoanele de mai sus. Se vede pe rezoluția aleasă, exact ca în joc." : "Atinge un element din previzualizare sau din listă ca să-l editezi."}</Text> : (
            <>
              <Label>NAME</Label>
              <TextInput testID="ui-name" value={nameText} onChangeText={setNameText} onEndEditing={() => nameText.trim() && nameText !== sel.name && patch({ name: nameText })} style={st.input} maxLength={48} />

              {(sel.type === "text" || sel.type === "button") && (
                <>
                  <Label>TEXT</Label>
                  <TextInput testID="ui-text" value={textText} onChangeText={setTextText} onEndEditing={() => textText !== (sel.text ?? "") && patch({ text: textText })} style={st.input} maxLength={200} multiline />
                  <Stepper label="FONT SIZE" testID="ui-font" value={sel.fontSize ?? 16} step={2} min={8} max={96} onChange={v => patch({ fontSize: v })} />
                  <Label>TEXT COLOR</Label>
                  <Colors testID="ui-textcolor" value={sel.textColor ?? "#ffffff"} onPick={c => patch({ textColor: c })} />
                </>
              )}
              {sel.type === "icon" && (
                <>
                  <Label>ICON (nume MaterialCommunityIcons, ex. star, heart, cog)</Label>
                  <TextInput testID="ui-icon" value={iconText} onChangeText={setIconText} autoCapitalize="none" autoCorrect={false}
                    onEndEditing={() => ICON_RE.test(iconText.trim()) && patch({ icon: iconText.trim() })} style={[st.input, iconText && !ICON_RE.test(iconText.trim()) && { borderColor: colors.error, borderWidth: 1 }]} maxLength={40} />
                  <Label>ICON COLOR</Label>
                  <Colors testID="ui-iconcolor" value={sel.textColor ?? "#ffffff"} onPick={c => patch({ textColor: c })} />
                </>
              )}

              <Label>ANCHOR</Label>
              <View style={st.grid}>
                {([0, 1, 2] as const).map(row => ([0, 1, 2] as const).map(col => {
                  const p = anchorPreset(col, row);
                  const on = sel.ax === p.ax && sel.ay === p.ay;
                  return <Pressable key={`${col}${row}`} testID={`ui-anchor-${col}${row}`} onPress={() => patch(p)} style={[st.cell, on && st.cellOn]}><View style={[st.dot, on && { backgroundColor: colors.brand }]} /></Pressable>;
                }))}
              </View>
              <Stepper label="OFFSET X (px)" testID="ui-ox" value={sel.ox} step={4} min={-4000} max={4000} onChange={v => patch({ ox: v })} />
              <Stepper label="OFFSET Y (px)" testID="ui-oy" value={sel.oy} step={4} min={-4000} max={4000} onChange={v => patch({ oy: v })} />
              <Stepper label="WIDTH (px)" testID="ui-w" value={sel.w} step={8} min={0} max={4000} onChange={v => patch({ w: v })} />
              <Stepper label="HEIGHT (px)" testID="ui-h" value={sel.h} step={8} min={0} max={4000} onChange={v => patch({ h: v })} />
              <Toggle testID="ui-fill" label="Fill parent" on={!!sel.fill} onPress={() => patch({ fill: !sel.fill })} />

              <Label>BACKGROUND</Label>
              <Colors testID="ui-color" value={sel.color} onPick={c => patch({ color: c })} />
              <Stepper label="TRANSPARENCY" testID="ui-transparency" value={sel.transparency} step={0.1} min={0} max={1} fmt={v => v.toFixed(1)} onChange={v => patch({ transparency: Math.round(v * 10) / 10 })} />
              <Stepper label="CORNER RADIUS" testID="ui-radius" value={sel.radius} step={4} min={0} max={200} onChange={v => patch({ radius: v })} />
              <Toggle testID="ui-visible" label="Visible at start" on={sel.visible} onPress={() => patch({ visible: !sel.visible })} />

              <Label>PARENT</Label>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.row}>
                <Pressable testID="ui-parent-screen" onPress={() => onChange(reparentElement(elements, sel.id, null))} style={[st.chip, !sel.parentId && st.chipOn]}><Text style={st.chipText}>Screen</Text></Pressable>
                {frames.filter(f => f.id !== sel.id).map(f => (
                  <Pressable key={f.id} testID={`ui-parent-${f.id}`} onPress={() => onChange(reparentElement(elements, sel.id, f.id))} style={[st.chip, sel.parentId === f.id && st.chipOn]}><Text style={st.chipText}>{f.name}</Text></Pressable>
                ))}
              </ScrollView>

              {sel.type === "button" && (
                <>
                  <Label>ON PRESS</Label>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.row}>
                    {ACTIONS.map(a => (
                      <Pressable key={a.kind} testID={`ui-action-${a.kind}`} onPress={() => patch({ action: a.kind === "show" || a.kind === "hide" || a.kind === "toggle" ? { kind: a.kind, target: (sel.action && "target" in sel.action ? sel.action.target : others[0]?.id) ?? "" } : ({ kind: a.kind } as UiAction) })}
                        style={[st.chip, (sel.action?.kind ?? "none") === a.kind && st.chipOn]}><Text style={st.chipText}>{a.label}</Text></Pressable>
                    ))}
                  </ScrollView>
                  {sel.action && "target" in sel.action && (
                    <>
                      <Label>TARGET</Label>
                      {others.length === 0 ? <Text style={st.hint}>Adaugă alt element ca țintă.</Text> : (
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.row}>
                          {others.map(o => (
                            <Pressable key={o.id} testID={`ui-target-${o.id}`} onPress={() => patch({ action: { kind: (sel.action as any).kind, target: o.id } })} style={[st.chip, (sel.action as any).target === o.id && st.chipOn]}><Text style={st.chipText}>{o.name}</Text></Pressable>
                          ))}
                        </ScrollView>
                      )}
                    </>
                  )}
                </>
              )}

              <View style={[st.row, { marginTop: 12 }]}>
                <Act testID="ui-up" icon="arrow-up" label="Forward" onPress={() => onChange(reorderElement(elements, sel.id, 1))} />
                <Act testID="ui-down" icon="arrow-down" label="Back" onPress={() => onChange(reorderElement(elements, sel.id, -1))} />
                <Act testID="ui-duplicate" icon="content-copy" label="Duplicate" onPress={() => { const id = `ui_${newId()}`; onChange(duplicateElement(elements, sel.id, id)); setSelId(id); }} />
                <Act testID="ui-delete" icon="trash-can-outline" label="Delete" danger onPress={() => { onChange(removeElement(elements, sel.id)); setSelId(null); }} />
              </View>
            </>
          )}
        </ScrollView>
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

function Stepper({ label, value, step, min, max, onChange, testID, fmt }: { label: string; value: number; step: number; min: number; max: number; onChange: (v: number) => void; testID: string; fmt?: (v: number) => string }) {
  const bump = (d: number) => onChange(Math.min(max, Math.max(min, Math.round((value + d) * 100) / 100)));
  return (
    <View style={st.stepRow}>
      <Text style={[st.label, { flex: 1, marginTop: 0 }]}>{label}</Text>
      <Pressable testID={`${testID}-minus`} onPress={() => bump(-step)} style={st.stepBtn} hitSlop={6}><Text style={st.stepText}>−</Text></Pressable>
      <Text testID={`${testID}-value`} style={st.value}>{fmt ? fmt(value) : String(Math.round(value))}</Text>
      <Pressable testID={`${testID}-plus`} onPress={() => bump(step)} style={st.stepBtn} hitSlop={6}><Text style={st.stepText}>+</Text></Pressable>
    </View>
  );
}

function Toggle({ label, on, onPress, testID }: { label: string; on: boolean; onPress: () => void; testID: string }) {
  return (
    <Pressable testID={testID} onPress={onPress} style={[st.toggle, on && st.chipOn]}>
      <MaterialCommunityIcons name={on ? "checkbox-marked" : "checkbox-blank-outline"} size={20} color={on ? colors.brand : colors.onSurface3} />
      <Text style={st.chipText}>{label}</Text>
    </Pressable>
  );
}

function Act({ icon, label, onPress, danger, testID }: { icon: string; label: string; onPress: () => void; danger?: boolean; testID: string }) {
  return (
    <Pressable testID={testID} onPress={onPress} style={st.act}>
      <MaterialCommunityIcons name={icon as any} size={18} color={danger ? colors.error : colors.onSurface2} />
      <Text style={[st.actText, danger && { color: colors.error }]}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: spacing.md },
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 17 },
  count: { color: colors.onSurface3, fontSize: 12 },
  row: { gap: 6, paddingHorizontal: spacing.md, paddingVertical: 4, alignItems: "center" },
  chip: { minHeight: 36, paddingHorizontal: 12, justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, maxWidth: 180 },
  chipOn: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  chipText: { color: colors.onSurface2, fontSize: 12, fontWeight: "700" },
  canvasArea: { height: 220, alignItems: "center", justifyContent: "center", marginVertical: 6, backgroundColor: colors.surface2 },
  addBtn: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 40, paddingHorizontal: 12, backgroundColor: colors.surface3, borderRadius: radius.md, borderWidth: 1, borderColor: colors.brand },
  addText: { color: colors.brand, fontSize: 12, fontWeight: "800" },
  inspector: { flex: 1 },
  hint: { color: colors.onSurface3, fontSize: 13, lineHeight: 18 },
  label: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginTop: 12, marginBottom: 4 },
  input: { color: colors.onSurface, backgroundColor: colors.surface3, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap", width: 132, gap: 6 },
  cell: { width: 40, height: 40, borderRadius: radius.sm, backgroundColor: colors.surface3, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border },
  cellOn: { borderColor: colors.brand },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.onSurface3 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  stepBtn: { width: 40, height: 36, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.sm },
  stepText: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  value: { color: colors.onSurface, fontSize: 14, fontWeight: "700", minWidth: 52, textAlign: "center" },
  toggle: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40, marginTop: 10, paddingHorizontal: 12, backgroundColor: colors.surface3, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, alignSelf: "flex-start" },
  swatchBtn: { padding: 3, borderRadius: 20, borderWidth: 2, borderColor: "transparent" },
  swatch: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: colors.border },
  act: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 40, paddingHorizontal: 12, backgroundColor: colors.surface3, borderRadius: radius.md },
  actText: { color: colors.onSurface2, fontSize: 12, fontWeight: "700" },
});
