import { Alert, AlertOptions, Platform } from "react-native";
import { chooseButton, DialogButton } from "./dialogChoice";

export function showDialog(title: string, message?: string, buttons: DialogButton[] = [{ text: "OK" }], options?: AlertOptions) {
  if (Platform.OS !== "web") { Alert.alert(title, message, buttons, options); return; }
  const text = message ? `${title}\n\n${message}` : title;
  if (buttons.length <= 1) { window.alert(text); buttons[0]?.onPress?.(); return; }
  chooseButton(text, buttons, q => window.confirm(q))?.onPress?.();
}
