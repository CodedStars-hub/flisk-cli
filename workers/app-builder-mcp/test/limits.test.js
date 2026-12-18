import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIp, overLimit } from "../src/limits.js";

const req = (ip) => new Request("https://x.test/mcp", { headers: ip ? { "cf-connecting-ip": ip } : {} });

function fakeCache() {
  const store = new Map();
  return {
    match: async (r) => (store.has(r.url) ? new Response(store.get(r.url)) : undefined),
    put: async (r, res) => void store.set(r.url, await res.text()),
  };
}

test("clientIp reads cf-connecting-ip and falls back to unknown", () => {
  assert.equal(clientIp(req("1.2.3.4")), "1.2.3.4");
  assert.equal(clientIp(req()), "unknown");
});

test("without a Cache API nothing is counted or capped", async () => {
  const saved = globalThis.caches;
  delete globalThis.caches;
  try {
    for (let i = 0; i < 5; i++) assert.deepEqual(await overLimit(req("1.1.1.1"), { MAX_CALLS_PER_IP_MINUTE: 1 }), { limited: false });
  } finally {
    if (saved) globalThis.caches = saved;
  }
});

test("per-minute cap limits the caller after N calls, per IP", async () => {
  const saved = globalThis.caches;
  globalThis.caches = { default: fakeCache() };
  try {
    const env = { MAX_CALLS_PER_IP_MINUTE: 2, MAX_CALLS_PER_IP_HOUR: 100 };
    assert.equal((await overLimit(req("2.2.2.2"), env)).limited, false);
    assert.equal((await overLimit(req("2.2.2.2"), env)).limited, false);
    assert.deepEqual(await overLimit(req("2.2.2.2"), env), { limited: true, retryAfter: 60 });
    assert.equal((await overLimit(req("3.3.3.3"), env)).limited, false);
  } finally {
    if (saved) globalThis.caches = saved; else delete globalThis.caches;
  }
});

test("per-hour cap reports a one hour retry", async () => {
  const saved = globalThis.caches;
  globalThis.caches = { default: fakeCache() };
  try {
    const env = { MAX_CALLS_PER_IP_MINUTE: 100, MAX_CALLS_PER_IP_HOUR: 1 };
    await overLimit(req("4.4.4.4"), env);
    assert.deepEqual(await overLimit(req("4.4.4.4"), env), { limited: true, retryAfter: 3600 });
  } finally {
    if (saved) globalThis.caches = saved; else delete globalThis.caches;
  }
});
