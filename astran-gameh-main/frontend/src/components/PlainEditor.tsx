// Editor simplu, fara internet: cand CodeMirror (incarcat de pe CDN) nu porneste, codul tot se poate scrie.
// Fara colorare, autocomplete sau cautare; erorile din ultima rulare apar ca lista deasupra textului.
import React, { useEffect, useRef, useState } from "react";
import { View, Text, TextInput, Pressable, StyleSheet, Platform } from "react-native";
import { colors } from "@/src/theme";
import type { ScriptDiagnostic } from "@/src/studio/scriptDiagnostics";
import { lineStart } from "@/src/studio/lineStart";

type Props = {
  path: string; initialSource: string; onChange: (path: string, source: string) => void; onRetry: () => void;
  diagnostics?: ScriptDiagnostic[]; gotoRequest?: { path: string; line: number; id: number };
};

export default function PlainEditor({ path, initialSource, onChange, onRetry, diagnostics, gotoRequest }: Props) {
  const [text, setText] = useState(initialSource);
  const [selection, setSelection] = useState<{ start: number; end: number } | undefined>();
  const input = useRef<TextInput>(null);

  useEffect(() => {
    if (!gotoRequest || gotoRequest.path !== path) return;
    const at = lineStart(text, gotoRequest.line);
    input.current?.focus();
    setSelection({ start: at, end: at });
  }, [gotoRequest?.id]);

  return (
    <View style={styles.wrap}>
      <View style={styles.bar}>
        <Text style={styles.note}>Editor simplu (offline) · {text.split("\n").length} linii</Text>
        <Pressable testID="plain-editor-retry" onPress={onRetry} hitSlop={8}><Text style={styles.retry}>Editorul complet</Text></Pressable>
      </View>
      {(diagnostics ?? []).slice(0, 3).map((d, i) => (
        <Text key={i} style={styles.diag} numberOfLines={2}>Linia {d.line}: {d.message}</Text>
      ))}
      <TextInput
        ref={input} testID="plain-editor-input" multiline value={text} selection={selection}
        onSelectionChange={() => { if (selection) setSelection(undefined); }}
        onChangeText={t => { setText(t); onChange(path, t); }}
        autoCapitalize="none" autoCorrect={false} spellCheck={false} style={styles.input}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.surface2 },
  bar: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 10, paddingVertical: 8 },
  note: { color: colors.onSurface3, fontSize: 11 },
  retry: { color: colors.brand, fontSize: 12, fontWeight: "700" },
  diag: { color: colors.error, fontSize: 12, paddingHorizontal: 10, paddingBottom: 4 },
  input: { flex: 1, color: colors.onSurface, fontSize: 13, lineHeight: 19, padding: 10, textAlignVertical: "top", fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
});
