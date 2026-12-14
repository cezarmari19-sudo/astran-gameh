import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import type { PendingLogin, PendingStore } from "./loginLink";

const KEY = "astran_pending_login";
const web = Platform.OS === "web";

export const pendingLogin: PendingStore & { save: (p: PendingLogin) => Promise<void> } = {
  async load() {
    try {
      const raw = web ? window.localStorage.getItem(KEY) : await SecureStore.getItemAsync(KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },
  async save(p) {
    if (web) window.localStorage.setItem(KEY, JSON.stringify(p));
    else await SecureStore.setItemAsync(KEY, JSON.stringify(p));
  },
  async clear() {
    try {
      if (web) window.localStorage.removeItem(KEY);
      else await SecureStore.deleteItemAsync(KEY);
    } catch {}
  },
};
