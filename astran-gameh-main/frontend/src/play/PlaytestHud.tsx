// frontend/src/play/PlaytestHud.tsx
// Bara de control a Playtest-ului din Studio (Stop / Pause-Resume / Restart) + panoul Output (Logs, Warnings, Errors).
// Se afiseaza DOAR cand Play ruleaza in modul test (vezi app/studio/playtest/[id].tsx); jucatorii obisnuiti nu o vad.
import React, { useState } from "react";
import { View, Text, Pressable, ScrollView, StyleSheet } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { colors, radius } from "@/src/theme";
import { OutputLine, OutputFilter, filterLines, countByKind } from "@/src/studio/scriptDiagnostics";

type Props = {
  paused: boolean;
  onTogglePause: () => void;
  onRestart: () => void;
  onStop: () => void;
  logs: OutputLine[];
  scripts: { server: boolean; client: boolean };
  fromSelected: boolean;
};

export default function PlaytestHud({ paused, onTogglePause, onRestart, onStop, logs, scripts, fromSelected }: Props) {
  const [showOut, setShowOut] = useState(false);
  const [filter, setFilter] = useState<OutputFilter>("all");
  const counts = countByKind(logs);
  const mode = scripts.server && scripts.client ? "server + client" : scripts.server ? "server only" : scripts.client ? "client only" : "scene only";
  return (
    <View pointerEvents="box-none" style={st.wrap} testID="playtest-hud">
      <View style={st.bar}>
        <Btn testID="playtest-stop" icon="stop" label="Stop" color={colors.error} onPress={onStop} />
        <Btn testID="playtest-pause" icon={paused ? "play" : "pause"} label={paused ? "Resume" : "Pause"} onPress={onTogglePause} />
        <Btn testID="playtest-restart" icon="restart" label="Restart" onPress={onRestart} />
        <Btn testID="playtest-output" icon="console" label={counts.error > 0 ? `Output · ${counts.error}!` : "Output"} color={counts.error > 0 ? colors.error : undefined} onPress={() => setShowOut(v => !v)} />
      </View>
      <Text style={st.mode} testID="playtest-mode">TEST · {mode}{fromSelected ? " · from selected" : ""}{paused ? " · PAUSED" : ""}</Text>
      {showOut && (
        <View style={st.panel} testID="playtest-output-panel">
          <View style={st.filters}>
            {(["all", "log", "warn", "error"] as OutputFilter[]).map(f => {
              const n = f === "all" ? logs.length : counts[f];
              return (
                <Pressable key={f} testID={`playtest-filter-${f}`} onPress={() => setFilter(f)} style={[st.chip, filter === f && st.chipOn]}>
                  <Text style={[st.chipText, filter === f && { color: colors.brand }]}>{f === "all" ? "All" : f === "log" ? "Logs" : f === "warn" ? "Warnings" : "Errors"} {n}</Text>
                </Pressable>
              );
            })}
          </View>
          <ScrollView style={{ maxHeight: 150 }} nestedScrollEnabled>
            {filterLines(logs, filter).map((l, i) => (
              <Text key={i} style={[st.line, l.kind === "error" && { color: colors.error }, l.kind === "warn" && { color: colors.warning }]}>{l.text}</Text>
            ))}
            {logs.length === 0 ? <Text style={st.line}>Niciun output (scripturile nu au printat nimic sau nu rulează în acest mod).</Text> : null}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

function Btn({ icon, label, onPress, color, testID }: { icon: string; label: string; onPress: () => void; color?: string; testID: string }) {
  return (
    <Pressable testID={testID} onPress={onPress} style={st.btn} hitSlop={4}>
      <MaterialCommunityIcons name={icon as any} size={20} color={color ?? colors.onSurface} />
      <Text style={[st.btnText, color ? { color } : null]}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  wrap: { position: "absolute", top: 8, left: 0, right: 0, alignItems: "center", zIndex: 50 },
  bar: { flexDirection: "row", gap: 6, backgroundColor: "rgba(15,16,18,0.85)", borderRadius: radius.lg, padding: 6, borderWidth: 1, borderColor: colors.border },
  btn: { minWidth: 58, minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 6, borderRadius: radius.md },
  btnText: { color: colors.onSurface2, fontSize: 10, fontWeight: "800", marginTop: 1 },
  mode: { color: colors.warning, fontSize: 10, fontWeight: "800", letterSpacing: 1, marginTop: 4, backgroundColor: "rgba(15,16,18,0.7)", paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, overflow: "hidden" },
  panel: { width: "92%", maxWidth: 560, marginTop: 6, backgroundColor: "rgba(15,16,18,0.92)", borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 8 },
  filters: { flexDirection: "row", gap: 6, marginBottom: 6 },
  chip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.border },
  chipOn: { borderColor: colors.brand },
  chipText: { color: colors.onSurface2, fontSize: 11, fontWeight: "700" },
  line: { color: colors.onSurface2, fontSize: 11, fontFamily: "monospace", paddingVertical: 1 },
});
