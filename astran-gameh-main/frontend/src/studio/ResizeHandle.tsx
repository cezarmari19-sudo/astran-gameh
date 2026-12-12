import React, { useRef } from "react";
import { View, PanResponder, StyleSheet } from "react-native";

// Maner tras cu degetul sau cu mouse-ul: in sus mareste panoul de dedesubt.
// `vertical`: maner pe marginea coloanei laterale; `height` e atunci latimea, iar tragerea spre stanga o mareste.
export default function ResizeHandle({ height, onResize, onDone, color, vertical }: {
  vertical?: boolean; height: number; onResize: (h: number) => void; onDone: () => void; color: string;
}) {
  const latest = useRef({ height, onResize, onDone });
  latest.current = { height, onResize, onDone };
  const start = useRef(height);
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { start.current = latest.current.height; },
    onPanResponderMove: (_, g) => latest.current.onResize(start.current - (vertical ? g.dx : g.dy)),
    onPanResponderRelease: () => latest.current.onDone(),
    onPanResponderTerminate: () => latest.current.onDone(),
  })).current;
  return (
    <View {...pan.panHandlers} testID="panel-resize" accessibilityLabel="Redimensionează panoul" style={vertical ? st.hitV : st.hit}>
      <View style={[vertical ? st.gripV : st.grip, { backgroundColor: color }]} />
    </View>
  );
}

const st = StyleSheet.create({
  hit: { height: 20, alignItems: "center", justifyContent: "center" },
  hitV: { width: 16, alignItems: "center", justifyContent: "center" },
  gripV: { width: 4, height: 44, borderRadius: 2 },
  grip: { width: 44, height: 4, borderRadius: 2 },
});
