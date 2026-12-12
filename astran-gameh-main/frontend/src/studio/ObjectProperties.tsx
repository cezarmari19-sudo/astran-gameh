// frontend/src/studio/ObjectProperties.tsx
// Sectiunea "Properties" din Inspector: Name, Parent (folder), Material, Transparency, Attributes.
// Toate valorile sunt proprietati reale ale obiectului (se salveaza cu scena, se randeaza in Play, iar atributele
// se citesc din scripturi cu part:GetAttribute). Nu e nimic static: totul vine din `obj` si se scrie prin onChange().
import React, { useEffect, useState } from "react";
import { View, Text, TextInput, Pressable, ScrollView, StyleSheet } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { colors, radius } from "@/src/theme";
import { SceneObj, SceneFolder, MODEL_TYPE } from "./sceneShared";
import { SCENE_MATERIALS, clamp01, setAttribute, removeAttribute, formatAttrValue, MAX_ATTRIBUTES } from "./sceneProps";

type Props = { obj: SceneObj; folders?: SceneFolder[]; onChange: (patch: Partial<SceneObj>) => void };

export default function ObjectProperties({ obj, folders, onChange }: Props) {
  const isSpawn = obj.type === "spawn";
  const isModel = obj.type === MODEL_TYPE;

  // --- Name: se salveaza la terminarea editarii (nu la fiecare litera, ca sa nu umplem istoricul de Undo) ---
  const [name, setName] = useState(obj.name ?? "");
  useEffect(() => { setName(obj.name ?? ""); }, [obj.id, obj.name]);
  const commitName = () => {
    const n = name.trim().slice(0, 64);
    if (n !== (obj.name ?? "")) onChange({ name: n || undefined });
  };

  // --- Attributes ---
  const [attrKey, setAttrKey] = useState("");
  const [attrVal, setAttrVal] = useState("");
  const [attrErr, setAttrErr] = useState<string | null>(null);
  useEffect(() => { setAttrKey(""); setAttrVal(""); setAttrErr(null); }, [obj.id]);
  const attrs = obj.attributes ?? {};
  const attrNames = Object.keys(attrs);
  const addAttr = () => {
    const r = setAttribute(obj.attributes, attrKey, attrVal);
    if ("error" in r) { setAttrErr(r.error); return; }
    setAttrErr(null);
    onChange({ attributes: r.attrs });
    setAttrKey(""); setAttrVal("");
  };

  const transparency = clamp01(obj.transparency);
  const bumpTransparency = (d: number) => {
    const v = Math.round(clamp01(transparency + d) * 10) / 10;
    onChange({ transparency: v === 0 ? undefined : v });
  };

  return (
    <View style={s.wrap} testID="obj-properties">
      <Text style={s.label}>NAME</Text>
      <TextInput
        testID="prop-name" value={name} onChangeText={setName} onEndEditing={commitName} onSubmitEditing={commitName}
        placeholder={obj.type} placeholderTextColor={colors.onSurface3} style={s.input} maxLength={64}
      />

      <Text style={s.label}>PARENT</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} keyboardShouldPersistTaps="handled">
        <Chip testID="prop-parent-root" on={!obj.folderId || !(folders ?? []).some(f => f.id === obj.folderId)} icon="earth" label="Workspace" onPress={() => onChange({ folderId: undefined })} />
        {(folders ?? []).map(f => (
          <Chip key={f.id} testID={`prop-parent-${f.id}`} on={obj.folderId === f.id} icon="folder-outline" label={f.name} onPress={() => onChange({ folderId: f.id })} />
        ))}
      </ScrollView>

      {!isSpawn && !isModel && (
        <>
          <Text style={s.label}>MATERIAL</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} keyboardShouldPersistTaps="handled">
            <Chip testID="prop-material-default" on={!obj.material} label="default" onPress={() => onChange({ material: undefined })} />
            {SCENE_MATERIALS.map(m => (
              <Chip key={m} testID={`prop-material-${m}`} on={obj.material === m} label={m} onPress={() => onChange({ material: m })} />
            ))}
          </ScrollView>

          <Text style={s.label}>TRANSPARENCY</Text>
          <View style={s.stepper}>
            <Pressable testID="prop-transparency-minus" onPress={() => bumpTransparency(-0.1)} style={s.stepBtn} hitSlop={6}><Text style={s.stepText}>-</Text></Pressable>
            <Text testID="prop-transparency-value" style={s.stepValue}>{transparency.toFixed(1)}</Text>
            <Pressable testID="prop-transparency-plus" onPress={() => bumpTransparency(0.1)} style={s.stepBtn} hitSlop={6}><Text style={s.stepText}>+</Text></Pressable>
          </View>
        </>
      )}

      <Text style={s.label}>ATTRIBUTES ({attrNames.length}/{MAX_ATTRIBUTES}) · în scripturi: part:GetAttribute("nume")</Text>
      {attrNames.map(k => (
        <View key={k} style={s.attrRow}>
          <Pressable style={{ flex: 1 }} onPress={() => { setAttrKey(k); setAttrVal(formatAttrValue(attrs[k])); setAttrErr(null); }}>
            <Text style={s.attrText} numberOfLines={1}>{k} = <Text style={{ color: colors.brand }}>{formatAttrValue(attrs[k])}</Text> <Text style={s.attrType}>{typeof attrs[k]}</Text></Text>
          </Pressable>
          <Pressable testID={`prop-attr-del-${k}`} onPress={() => onChange({ attributes: removeAttribute(obj.attributes, k) })} hitSlop={8}>
            <MaterialCommunityIcons name="close" size={18} color={colors.error} />
          </Pressable>
        </View>
      ))}
      <View style={s.addRow}>
        <TextInput testID="prop-attr-key" value={attrKey} onChangeText={setAttrKey} placeholder="nume" placeholderTextColor={colors.onSurface3} style={[s.input, { flex: 1 }]} autoCapitalize="none" autoCorrect={false} maxLength={32} />
        <TextInput testID="prop-attr-value" value={attrVal} onChangeText={setAttrVal} placeholder="valoare" placeholderTextColor={colors.onSurface3} style={[s.input, { flex: 1 }]} autoCapitalize="none" autoCorrect={false} maxLength={128} onSubmitEditing={addAttr} />
        <Pressable testID="prop-attr-add" onPress={addAttr} style={s.addBtn}><MaterialCommunityIcons name="plus" size={20} color={colors.onBrand} /></Pressable>
      </View>
      {attrErr ? <Text style={s.err}>{attrErr}</Text> : null}
    </View>
  );
}

function Chip({ label, on, onPress, icon, testID }: { label: string; on: boolean; onPress: () => void; icon?: string; testID: string }) {
  return (
    <Pressable testID={testID} onPress={onPress} style={[s.chip, on && s.chipOn]}>
      {icon ? <MaterialCommunityIcons name={icon as any} size={14} color={on ? colors.brand : colors.onSurface3} /> : null}
      <Text style={[s.chipText, on && { color: colors.brand }]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  wrap: { paddingBottom: 8 },
  label: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginTop: 8, marginBottom: 4 },
  input: { color: colors.onSurface, fontSize: 14, backgroundColor: colors.surface3, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 8 },
  chips: { gap: 6, paddingVertical: 2 },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 36, paddingHorizontal: 12, backgroundColor: colors.surface3, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border },
  chipOn: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  chipText: { color: colors.onSurface2, fontSize: 12, fontWeight: "700", maxWidth: 120 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 10 },
  stepBtn: { width: 40, height: 36, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.sm },
  stepText: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  stepValue: { color: colors.onSurface, fontSize: 15, fontWeight: "700", minWidth: 36, textAlign: "center" },
  attrRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 34, paddingHorizontal: 4 },
  attrText: { color: colors.onSurface2, fontSize: 13 },
  attrType: { color: colors.onSurface3, fontSize: 10 },
  addRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  addBtn: { width: 40, height: 38, alignItems: "center", justifyContent: "center", backgroundColor: colors.brand, borderRadius: radius.sm },
  err: { color: colors.error, fontSize: 12, marginTop: 4 },
});
