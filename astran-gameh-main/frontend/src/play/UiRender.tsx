// frontend/src/play/UiRender.tsx
// Randeaza interfata jocului (scene.ui) - IDENTIC in Play si in previzualizarea din UI Editor, pe baza lui layoutRect /
// absoluteRect din uiLayout.ts. In Play: neinteractiv, cu exceptia butoanelor (onPress). In editor: orice element se poate
// selecta (onSelect), iar cele ascunse la pornire apar estompate.
import React from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { UiElement, absoluteRect, isShown } from "@/src/studio/uiLayout";

type Props = {
  elements: readonly UiElement[];
  width: number;                       // dimensiunea (logica) a ecranului pe care se aseaza interfata
  height: number;
  hidden: ReadonlySet<string>;         // ids ascunse acum (starea de rulare; in editor: cele cu visible=false)
  onPress?: (el: UiElement) => void;   // Play: apasare pe buton
  editor?: { selectedId: string | null; onSelect: (id: string) => void };
};

export function withAlpha(hex: string, transparency: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) return "transparent";
  const n = parseInt(m[1], 16);
  const a = Math.min(1, Math.max(0, 1 - transparency));
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export default function UiRender({ elements, width, height, hidden, onPress, editor }: Props) {
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { width, height }]} testID="ui-layer">
      {elements.map(el => {
        const r = absoluteRect(elements, el.id, width, height);
        if (!r) return null;
        const shown = isShown(elements, hidden, el.id);
        if (!shown && !editor) return null;
        const selected = editor?.selectedId === el.id;
        const style = [
          st.el,
          { left: r.x, top: r.y, width: r.w, height: r.h, backgroundColor: withAlpha(el.color, el.transparency), borderRadius: el.radius, opacity: shown ? 1 : 0.35 },
          selected && st.selected,
        ];
        const content =
          el.type === "icon" ? <MaterialCommunityIcons name={(el.icon ?? "star") as any} size={Math.max(8, Math.min(r.w, r.h) * 0.7)} color={el.textColor ?? "#ffffff"} />
          : el.type === "frame" ? null
          : <Text numberOfLines={3} style={{ color: el.textColor ?? "#ffffff", fontSize: el.fontSize ?? 16, fontWeight: el.type === "button" ? "700" : "400", textAlign: "center" }}>{el.text ?? ""}</Text>;
        if (editor) {
          return <Pressable key={el.id} testID={`ui-el-${el.id}`} onPress={() => editor.onSelect(el.id)} style={style}>{content}</Pressable>;
        }
        if (el.type === "button" && onPress) {
          return <Pressable key={el.id} testID={`ui-el-${el.id}`} onPress={() => onPress(el)} style={style}>{content}</Pressable>;
        }
        return <View key={el.id} testID={`ui-el-${el.id}`} pointerEvents="none" style={style}>{content}</View>;
      })}
    </View>
  );
}

const st = StyleSheet.create({
  el: { position: "absolute", alignItems: "center", justifyContent: "center", overflow: "hidden" },
  selected: { borderWidth: 2, borderColor: "#22d3ee" },
});
