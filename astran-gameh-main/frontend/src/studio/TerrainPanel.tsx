// frontend/src/studio/TerrainPanel.tsx
// Terrain Editor: creeaza terenul (Flat/Hills/Mountains/Valleys), pensule (Raise, Lower, Smooth, Flatten, Paint, Erase),
// raza/intensitate, materiale, apa. Pensula modifica heightmap-ul REAL din scena (scene.terrain), direct in viewport.
// Aici doar alegem unealta; gestul din viewport il face create.tsx. Totul trece prin onTerrain() => Undo/Redo + salvare.
import React, { useState } from "react";
import { View, Text, Pressable, ScrollView, StyleSheet } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { colors, radius, spacing } from "@/src/theme";
import {
  SceneTerrain, BrushTool, TerrainKind, TERRAIN_MATERIALS, TERRAIN_COLORS, createTerrain, setWater,
} from "@/src/studio/terrain";

export type BrushState = { on: boolean; tool: BrushTool; radius: number; strength: number; material: number };

const TOOLS: { id: BrushTool; icon: string; label: string }[] = [
  { id: "raise", icon: "arrow-up-bold-outline", label: "Raise" },
  { id: "lower", icon: "arrow-down-bold-outline", label: "Lower" },
  { id: "smooth", icon: "blur", label: "Smooth" },
  { id: "flatten", icon: "equal", label: "Flatten" },
  { id: "paint", icon: "brush", label: "Paint" },
  { id: "erase", icon: "eraser", label: "Erase" },
];
const KINDS: { id: TerrainKind; label: string }[] = [
  { id: "flat", label: "Flat" }, { id: "hills", label: "Hills" }, { id: "mountains", label: "Mountains" }, { id: "valleys", label: "Valleys" },
];
const SIZES = [80, 160, 240];

type Props = {
  terrain?: SceneTerrain;
  brush: BrushState;
  onBrush: (b: BrushState) => void;
  onTerrain: (t: SceneTerrain | null) => void; // null = sterge terrain-ul
  onClose: () => void;
  height?: number;
};

export default function TerrainPanel({ terrain, brush, onBrush, onTerrain, onClose, height }: Props) {
  const [size, setSize] = useState(80);
  const seed = () => 1 + Math.floor(Math.random() * 100000);
  const set = (p: Partial<BrushState>) => onBrush({ ...brush, ...p });

  return (
    <View style={st.panel} testID="terrain-panel">
      <View style={st.header}>
        <MaterialCommunityIcons name="terrain" size={18} color={colors.brand} />
        <Text style={st.title}>Terrain</Text>
        <View style={{ flex: 1 }} />
        {terrain ? (
          <Pressable testID="terrain-brush-toggle" onPress={() => set({ on: !brush.on })} style={[st.pill, brush.on && st.pillOn]}>
            <MaterialCommunityIcons name="brush-variant" size={16} color={brush.on ? colors.onBrand : colors.onSurface2} />
            <Text style={[st.pillText, brush.on && { color: colors.onBrand }]}>{brush.on ? "Brush ON" : "Brush OFF"}</Text>
          </Pressable>
        ) : null}
        <Pressable testID="terrain-close" onPress={onClose} hitSlop={8} style={st.iconBtn}><MaterialCommunityIcons name="close" size={20} color={colors.onSurface2} /></Pressable>
      </View>

      <ScrollView style={{ maxHeight: height ? height - 50 : 250 }} nestedScrollEnabled keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: spacing.md, paddingBottom: 10 }}>
        {!terrain ? (
          <>
            <Text style={st.label}>CREATE TERRAIN</Text>
            <Row>{SIZES.map(s => <Chip key={s} testID={`terrain-size-${s}`} on={size === s} label={`${s} m`} onPress={() => setSize(s)} />)}</Row>
            <Text style={st.hint}>Păstrează terenul ≥ 80 m (baseplate-ul): în afara lui, solul din joc rămâne plat la y=0.</Text>
            <Row>
              {KINDS.map(k => <Chip key={k.id} testID={`terrain-create-${k.id}`} on={false} label={k.label} onPress={() => onTerrain(createTerrain({ size, kind: k.id, seed: seed() }))} />)}
            </Row>
          </>
        ) : (
          <>
            <Text style={st.label}>TOOL {brush.on ? "· trage cu degetul pe teren" : "· pornește Brush ca să sculptezi"}</Text>
            <Row>
              {TOOLS.map(t => (
                <Pressable key={t.id} testID={`terrain-tool-${t.id}`} onPress={() => set({ tool: t.id })} style={[st.tool, brush.tool === t.id && st.toolOn]}>
                  <MaterialCommunityIcons name={t.icon as any} size={20} color={brush.tool === t.id ? colors.brand : colors.onSurface2} />
                  <Text style={[st.toolText, brush.tool === t.id && { color: colors.brand }]}>{t.label}</Text>
                </Pressable>
              ))}
            </Row>
            <Stepper label="RADIUS (m)" testID="terrain-radius" value={brush.radius} step={1} min={1} max={20} fmt={v => String(v)} onChange={v => set({ radius: v })} />
            <Stepper label="STRENGTH" testID="terrain-strength" value={brush.strength} step={0.1} min={0.1} max={1} fmt={v => v.toFixed(1)} onChange={v => set({ strength: Math.round(v * 10) / 10 })} />
            {brush.tool === "paint" && (
              <>
                <Text style={st.label}>MATERIAL</Text>
                <Row>
                  {TERRAIN_MATERIALS.map((m, i) => (
                    <Pressable key={m} testID={`terrain-material-${m}`} onPress={() => set({ material: i })} style={[st.chip, brush.material === i && st.chipOn]}>
                      <View style={[st.swatch, { backgroundColor: TERRAIN_COLORS[m] }]} />
                      <Text style={[st.chipText, brush.material === i && { color: colors.brand }]}>{m}</Text>
                    </Pressable>
                  ))}
                </Row>
              </>
            )}
            <Text style={st.label}>WATER</Text>
            <Row>
              <Chip testID="terrain-water-toggle" on={terrain.water !== undefined} label={terrain.water !== undefined ? "Water ON" : "Water OFF"} onPress={() => onTerrain(setWater(terrain, terrain.water !== undefined ? undefined : 0))} />
              {terrain.water !== undefined && (
                <>
                  <Chip testID="terrain-water-minus" on={false} label="−" onPress={() => onTerrain(setWater(terrain, (terrain.water ?? 0) - 0.5))} />
                  <Text style={st.value} testID="terrain-water-value">y = {(terrain.water ?? 0).toFixed(1)}</Text>
                  <Chip testID="terrain-water-plus" on={false} label="+" onPress={() => onTerrain(setWater(terrain, (terrain.water ?? 0) + 0.5))} />
                </>
              )}
            </Row>
            <Text style={st.label}>REGENERATE (se poate anula cu Undo)</Text>
            <Row>
              {KINDS.map(k => (
                <Chip key={k.id} testID={`terrain-regen-${k.id}`} on={false} label={k.label}
                  onPress={() => { const n = createTerrain({ res: terrain.res, size: terrain.size, kind: k.id, seed: seed() }); onTerrain(terrain.water !== undefined ? { ...n, water: terrain.water } : n); }} />
              ))}
              <Chip testID="terrain-remove" on={false} danger label="Remove terrain" onPress={() => onTerrain(null)} />
            </Row>
          </>
        )}
      </ScrollView>
    </View>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.row} keyboardShouldPersistTaps="handled">{children}</ScrollView>;
}
function Chip({ label, on, onPress, testID, danger }: { label: string; on: boolean; onPress: () => void; testID: string; danger?: boolean }) {
  return (
    <Pressable testID={testID} onPress={onPress} style={[st.chip, on && st.chipOn]}>
      <Text style={[st.chipText, on && { color: colors.brand }, danger && { color: colors.error }]}>{label}</Text>
    </Pressable>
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
  pill: { flexDirection: "row", alignItems: "center", gap: 4, height: 34, paddingHorizontal: 12, borderRadius: radius.pill, backgroundColor: colors.surface3 },
  pillOn: { backgroundColor: colors.brand },
  pillText: { color: colors.onSurface2, fontSize: 12, fontWeight: "800" },
  iconBtn: { width: 36, height: 36, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3 },
  label: { color: colors.onSurface3, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginTop: 10, marginBottom: 4 },
  hint: { color: colors.onSurface3, fontSize: 11, marginTop: 4 },
  row: { gap: 6, alignItems: "center", paddingVertical: 2 },
  tool: { minWidth: 62, alignItems: "center", gap: 2, paddingVertical: 6, paddingHorizontal: 8, backgroundColor: colors.surface3, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  toolOn: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  toolText: { color: colors.onSurface2, fontSize: 10, fontWeight: "700" },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 12, backgroundColor: colors.surface3, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border },
  chipOn: { borderColor: colors.brand, backgroundColor: colors.brandTint },
  chipText: { color: colors.onSurface2, fontSize: 12, fontWeight: "700" },
  swatch: { width: 14, height: 14, borderRadius: 7 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  stepBtn: { width: 40, height: 36, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3, borderRadius: radius.sm },
  stepText: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  value: { color: colors.onSurface, fontSize: 14, fontWeight: "700", minWidth: 44, textAlign: "center" },
});
