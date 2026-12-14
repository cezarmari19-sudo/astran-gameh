// Logica pura (fara React Native, testabila in Node) pentru loginul prin link.
// Un link este acceptat DOAR daca raspunde unei autentificari pornite pe acest dispozitiv.
export type PendingLogin = { login_state: string; verifier: string; expires_at: number };
export type PendingStore = { load: () => Promise<PendingLogin | null>; clear: () => Promise<void> };

function param(url: string, name: string): string | null {
  const m = url.match(new RegExp("[?#&]" + name + "=([^&#]+)"));
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

export function parseLoginLink(url: string | null | undefined) {
  if (!url) return null;
  const session_id = param(url, "session_id");
  const login_state = param(url, "login_state");
  return session_id ? { session_id, login_state } : null;
}

const inflight = new Map<string, Promise<boolean>>();

// false = link ignorat (nu s-a facut nicio cerere, iar sesiunea curenta ramane neatinsa)
export function completeLoginLink(
  url: string | null | undefined,
  store: PendingStore,
  exchange: (p: { session_id: string; login_state: string; verifier: string }) => Promise<void>,
  now: () => number = Date.now,
): Promise<boolean> {
  const link = parseLoginLink(url);
  if (!link || !link.login_state) return Promise.resolve(false);
  const key = link.login_state + " " + link.session_id;
  const running = inflight.get(key);
  if (running) return running;
  const job = (async () => {
    const pending = await store.load();
    if (!pending || pending.login_state !== link.login_state || pending.expires_at <= now()) return false;
    await store.clear();   // o singura folosire
    await exchange({ session_id: link.session_id, login_state: pending.login_state, verifier: pending.verifier });
    return true;
  })().finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}
