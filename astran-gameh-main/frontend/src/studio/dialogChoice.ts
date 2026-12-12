// Pe web, Alert.alert din react-native-web nu face nimic. Aici transformam aceleasi butoane in intrebari confirm().
// Modul PUR (testat in dialogChoice.test.mts).
export type DialogButton = { text?: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void };

// Intrebam pe rand: intai actiunile sigure, apoi cele distructive. Daca userul refuza tot, se aplica butonul
// "cancel"; daca nu exista, actiunea sigura (niciodata o stergere implicita).
export function chooseButton(message: string, buttons: DialogButton[], confirm: (q: string) => boolean): DialogButton | undefined {
  if (buttons.length <= 1) return buttons[0];
  const actions = buttons.filter(b => b.style !== "cancel");
  const ordered = [...actions.filter(b => b.style !== "destructive"), ...actions.filter(b => b.style === "destructive")];
  const chosen = ordered.find(b => confirm(`${message}\n\nOK = ${b.text ?? "OK"}`));
  return chosen ?? buttons.find(b => b.style === "cancel") ?? ordered[0];
}
