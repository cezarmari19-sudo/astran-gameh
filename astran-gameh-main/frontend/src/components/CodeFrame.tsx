// Gazda paginii editorului. Pe telefon e un WebView; pe web react-native-webview nu exista, deci folosim un iframe izolat.
import React, { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Platform } from "react-native";
import { WebView } from "react-native-webview";

export type CodeFrameHandle = { postMessage: (data: string) => void };
type Props = { html: string; onMessage: (e: { nativeEvent: { data: string } }) => void; style?: any; testID?: string; hidden?: boolean };

const CodeFrame = forwardRef<CodeFrameHandle, Props>(function CodeFrame({ html, onMessage, style, testID, hidden }, ref) {
  const native = useRef<WebView>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;

  useImperativeHandle(ref, () => ({
    postMessage: (data: string) => {
      if (Platform.OS === "web") frame.current?.contentWindow?.postMessage(data, "*");
      else native.current?.postMessage(data);
    },
  }), []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    // acceptam mesaje DOAR de la iframe-ul nostru
    const listen = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow && typeof e.data === "string") handler.current({ nativeEvent: { data: e.data } });
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);

  if (Platform.OS === "web") {
    return React.createElement("iframe", {
      ref: frame, srcDoc: html, sandbox: "allow-scripts", title: "code-editor", "data-testid": testID,
      style: hidden ? { border: 0, width: 0, height: 0, position: "absolute" } : { border: 0, width: "100%", height: "100%", flex: 1 },
    });
  }
  return (
    <WebView ref={native} testID={testID} source={{ html }} originWhitelist={["*"]} onMessage={onMessage}
      javaScriptEnabled domStorageEnabled style={style} />
  );
});

export default CodeFrame;
