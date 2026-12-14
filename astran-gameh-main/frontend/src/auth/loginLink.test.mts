import test from "node:test";
import assert from "node:assert/strict";
import { completeLoginLink, type PendingLogin } from "./loginLink.ts";

function setup(expires = Date.now() + 60000) {
  let p: PendingLogin | null = { login_state: "mine", verifier: "v", expires_at: expires };
  const sent: any[] = [];
  return {
    sent,
    store: { load: async () => p, clear: async () => { p = null; } },
    exchange: async (x: any) => { sent.push(x); },
  };
}

test("link legitim: o singura cerere, chiar daca e livrat de doua ori simultan", async () => {
  const s = setup(); const url = "app:///?login_state=mine#session_id=abc";
  await Promise.all([completeLoginLink(url, s.store, s.exchange), completeLoginLink(url, s.store, s.exchange)]);
  assert.equal(await completeLoginLink(url, s.store, s.exchange), false);
  assert.deepEqual(s.sent, [{ session_id: "abc", login_state: "mine", verifier: "v" }]);
});

test("link strain / modificat / expirat: nicio cerere", async () => {
  for (const url of ["app:///#session_id=evil", "app:///?login_state=other#session_id=evil",
    "app:///?login_state=%E0%A4%A#session_id=x", null]) {
    const s = setup();
    assert.equal(await completeLoginLink(url, s.store, s.exchange), false);
    assert.equal(s.sent.length, 0);
    assert.ok(await s.store.load(), "incercarea legitima ramane");
  }
  const e = setup(Date.now() - 1);
  assert.equal(await completeLoginLink("app:///?login_state=mine#session_id=a", e.store, e.exchange), false);
});
