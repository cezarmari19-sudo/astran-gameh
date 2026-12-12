// frontend/src/studio/LightingPanel.tsx
// Lighting Editor: lumina ambientala, soarele (directional: culoare, intensitate, azimut, elevatie), ceata si culoarea cerului.
// Valorile se salveaza in scene.lighting / scene.sky, se vad live in viewport si se aplica la fel in Play
// (peste nivelul grafic al jucatorului). Shadows, Point/Spot light si Skybox cu imagine NU sunt implementate (vezi raportul).
import React from "react";
import { View, Text, Pressable, ScrollView, StyleSheet } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { colors, radius, spacing } from "@/src/theme";
import { SceneLighting, patchLighting, LIGHTING_DEFAULTS } from "@/src/studio/lighting";

const LIGHT_COLORS = ["#ffffff", "#fff1c9", "#ffd6a5", "#ffb3a1", "#cfe3ff", "#d9c8ff"];
const SKY_COLORS = ["#0F1012", "#1b2a49", "#4a90d9", "#87ceeb", "#e8a87c", "#cfd8dc"];
const FOG_COLORS = ["#0F1012", "#87ceeb", "#cfd8dc", "#e8d9c3"];

type Props = {
  lighting?: SceneLighting;
  sky: string;
  onLighting: (l: SceneLighting | undefined) => void;
  onSky: (color: string) => void;
  onClose: () => void;
  height?: number;
};

export default function LightingPanel({ lighting, sky, onLighting, onSky, onClose, height }: Props) {
  const l = lighting ?? {};
  const patch = (p: Partial<SceneLighting>) => onLighting(patchLighting(lighting, p));
  const ambient = l.ambient ?? LIGHTING_DEFAULTS.ambient, sun = l.sun ?? LIGHTING_DEFAULTS.sun;
  const az = l.sunAzimuth ?? 39, el = l.sunElevation ?? 57;
  const fogNear = l.fogNear ?? LIGHTING_DEFAULTS.fogNear, fogFar = l.fogFar ?? LIGHTING_DEFAULTS.fogFar;

  return (
    <View style={st.panel} testID="lighting-panel">
      <View style={st.header}>
        <MaterialCommunityIcons name="white-balance-sunny" size={18} color={colors.brand} />
        <Text style={st.title}>Lighting</Text>
        <View style={{ flex: 1 }} />
        <Pressable testID="lighting-reset" onPress={() => onLighting(undefined)} style={st.pill}><Text style={st.pillText}>Reset</Text></Pressable>
        <Pressable testID="lighting-close" onPress={onClose} hitSlop={8} style={st.iconBtn}><MaterialCommunityIcons name="close" size={20} color={colors.onSurface2} /></Pressable>
      </View>
      <ScrollView style={{ maxHeight: height ? height - 50 : 250 }} nestedScrollEnabled keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: spacing.md, paddingBottom: 10 }}>
        <Stepper label="AMBIENT" testID="lighting-ambient" value={ambient} step={0.1} min={0} max={2} fmt={v => v.toFixed(1)} onChange={v => patch({ ambient: v })} />
        <Colors testID="lighting-ambient-color" value={l.ambientColor ?? "#ffffff"} options={LIGHT_COLORS} onPick={c => patch({ ambientColor: c })} />
        <Stepper label="SUN (DIRECTIONAL)" testID="lighting-sun" value={sun} step={0.1} min={0} max={3} fmt={v => v.toFixed(1)} onChange={v => patch({ sun: v })} />
        <Colors testID="lighting-sun-color" value={l.sunColor ?? "#ffffff"} options={LIGHT_COLORS} onPick={c => patch({ sunColor: c })} />
        <Stepper label="SUN AZIMUTH °" testID="lighting-azimuth" value={az} step={15} min={0} max={360} fmt={v => String(Math.round(v))} onChange={v => patch({ sunAzimuth: v, sunElevation: l.sunElevation ?? el })} />
        <Stepper label="SUN ELEVATION °" testID="lighting-elevation" value={el} step={5} min={5} max={90} fmt={v => String(Math.round(v))} onChange={v => patch({ sunElevation: v, sunAzimuth: l.sunAzimuth ?? az })} />

        <Text style={st.label}>SKY</Text>
        <Colors testID="lighting-sky" value={sky} options={SKY_COLORS} onPick={onSky} />

        <Text style={st.label}>FOG</Text>
        <View style={st.row}>
          <Pressable testID="lighting-fog-toggle" onPress={() => patch({ fog: !l.fog })} style={[st.chip, l.fog && st.chipOn]}>
            <Text style={[st.chipText, l.fog && { color: colors.brand }]}>{l.fog ? "Fog ON" : "Fog OFF"}</Text>
          </Pressable>
        </View>
        {l.fog ? (
          <>
            <Stepper label="NEAR (m)" testID="lighting-fog-near" value={fogNear} step={10} min={0} max={2000} fmt={v => String(Math.round(v))} onChange={v => patch({ fogNear: v, fogFar: l.fogFar ?? fogFar })} />
            <Stepper label="FAR (m)" testID="lighting-fog-far" value={fogFar} step={10} min={1} max={4000} fmt={v => String(Math.round(v))} onChange={v => patch({ fogFar: v, fogNear: l.fogNear ?? fogNear })} />
            <Colors testID="lighting-fog-color" value={l.fogColor ?? sky} options={FOG_COLORS} onPick={c => patch({ fogColor: c })} />
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function Colors({ value, options, onPick, testID }: { value: string; options: string[]; onPick: (c: string) => void; testID: string }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.row} keyboardShouldPersistTaps="handled">
      {options.map(c => (
        <Pressable key={c} testID={`${testID}-${c.slice(1)}`} onPress={() => onPick(c)} style={[st.swatchBtn, value.toLowerCase() === c.toLowerCase() && { borderColor: colors.brand }]}>
          <View style={[st.swatch, { backgroundColor: c }]} />
        </Pressable>
      ))}
    </ScrollView>
  );
}
function Stepper({ label, value, step, min, max, fmt, onChange, testID }: { label: string; value: number; step: number; min: number; max: number; fmt: (v: number) => string; onChange: (v: number) => void; testID: string }) {
  const bump = (d: number) => onChange(Math.min(max, Math.max(min, Math.round((value + d) * 100) / 100)));
  return (
    <View style={st.stepRow}>
      <Text style={[st.label, { flex: 1, marginTop: 0 }]}>{label}</Text>
      <Pressable testID={`${testID}-minus`} onPress={() => bump(-step)} style={st.stepBtn} hitSlop={6}><Text style={st.stepText}>−</Text></Pressable>
      <Text testID={`${testID}-value`} style={st.value}>{fmt(value)}</Text>
      <Pressable testID={`${testID}-plus`} onPress={() => bump(step)} style={st.stepBtn} hitSlop={6}><Text style={st.stepText}>+</Text></Pressable>
    </View>
  );
}

const st = StyleSheet.create({
  panel: { backgroundColor: colors.surface2, borderTopWidth: 1, borderColor: colors.border },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: spacing.md, paddingVertical: 8 },
  title: { color: colors.onSurface, fontWeight: "800", fontSize: 14 },
  pill: { height: 34, paddingHorizontal: 12, borderRadius: radius.pill, backgroundColor: colors.surface3, alignItems: "center", justifyContent: "center" },
  pillText: { color: colors.onSurface2, fontSize: 12, fontWeight: "800" },
  iconBtn: { width: 36, height: 36, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3 },
  label: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginTop: 10, marginBottom: 4 },
  row: { gap: 6, alignItems: "center", paddingVertical: 4 },
  chip: { minHeight: 36, paddingHorizontal: 12, justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border },
  chipOn: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  chipText: { color: colors.onSurface2, fontSize: 12, fontWeight: "700" },
  swatchBtn: { padding: 3, borderRadius: 20, borderWidth: 2, borderColor: "transparent" },
  swatch: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: colors.border },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  stepBtn: { width: 40, height: 36, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.sm },
  stepText: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  value: { color: colors.onSurface, fontSize: 14, fontWeight: "700", minWidth: 44, textAlign: "center" },
});
