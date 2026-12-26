import { expect, spyOn, test } from "bun:test";
import { serve } from "./index";

test("serves custom models in the v2 catalog only on the catalog route", async () => {
  const server = await serve(import.meta.dir + "/examples", 0, "127.0.0.1");
  try {
    const url = new URL("/experimental/v2.0/api.json", server.url);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      demo: { id: "demo", models: {
        "demo-chat": { id: "demo-chat", limit: { context: 32768 },
          cost: { text: { input: { price: 0.5 }, output: { price: 1.5 } } } },
      } },
    });
    expect((await fetch(url, { method: "POST" })).ok).toBe(false);
    expect((await fetch(new URL("/provider.toml", url))).status).toBe(404);
    expect((await fetch(new URL("/health", url))).ok).toBe(true);
  } finally {
    server.stop(true);
  }
});

test("account reads are socket-only and dispatch to a fixed adapter with no cache", async () => {
  const unix = "/tmp/bridge-" + crypto.randomUUID() + ".sock"
  const tcp = await serve(import.meta.dir + "/examples", 0, "127.0.0.1")
  const calls: string[] = []
  const local = await serve(import.meta.dir + "/examples", 0, "127.0.0.1", [], unix, (async (input, init) => {
    calls.push(String(input), new Headers(init?.headers).get("authorization") ?? "")
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "abc" }] })
    return Response.json({ on_plan: false, plan_name: null, plan_used_pct: 0, plan_exhausted: false,
      used_pct: 25, exhausted: false, models_enabled: true, activated: true, reset_at: null })
  }) as typeof fetch)
  try {
    const url = "http://localhost/v1/account"
    const headers = { authorization: "Bearer sample-secret", "x-account-provider": "tokenharbor" }
    expect((await fetch(new URL("/v1/account", tcp.url), { method: "POST", headers })).status).toBe(404)
    expect((await fetch(new URL("/v1/account/providers", tcp.url))).status).toBe(404)
    const manifest = await (await fetch(url + "/providers", { unix })).json() as { id: string }[]
    expect(manifest.map((a: { id: string }) => a.id)).toEqual(["kenari", "tokenharbor", "bynara", "longcat-models", "longcat-ai-models", "opendesign-models", "meta", "openrouter-key"])
    expect((await fetch(url, { unix, method: "POST", headers: { ...headers, "x-account-provider": "https://other.test" } })).status).toBe(400)
    expect(calls).toHaveLength(0)
    const response = await fetch(url, { unix, method: "POST", headers })
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json() as import("./account/types").ProviderAccountResult
    expect(body.account.windows?.[0]?.percent).toBe(25)
    expect(JSON.stringify(body)).not.toContain("sample-secret")
    expect(calls).toEqual(["https://tokenharbor.ai/api/cli/free-tier", "Bearer sample-secret", "https://tokenharbor.ai/v1/models", "Bearer sample-secret"])
  } finally {
    await tcp.stop(true)
    await local.stop(true)
  }
})

test("cached temporary free rates with no verified list disappear at expiry", async () => {
  const { catalogView } = await import("./catalog")
  const fixture = { tokenharbor: { id: "tokenharbor", models: {
    free: { id: "free", name: "Free", x_offer: { kind: "free", ends_at: "2000-01-01T00:00:00Z" },
      cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
  } } }
  for (const path of ["/experimental/v2.0/api.json", "/api.json"]) {
    const view = JSON.stringify(catalogView(structuredClone(fixture), new URL("http://localhost" + path)))
    expect(view).not.toContain("x_offer")
    expect(view).not.toContain('"cost"')
  }
})

test("catalog ETag honors RFC 9110 If-None-Match forms", async () => {
  const server = await serve(import.meta.dir + "/examples", 0, "127.0.0.1");
  try {
    const url = new URL("/api.json", server.url);
    const first = await fetch(url);
    const etag = first.headers.get("etag")!;
    await first.arrayBuffer();
    expect(etag).toMatch(/^"[^"]+"$/);
    for (const inm of [etag, `"other", ${etag}`, "*", `W/${etag}`]) {
      expect((await fetch(url, { headers: { "if-none-match": inm } })).status).toBe(304);
    }
    expect((await fetch(url, { headers: { "if-none-match": '"stale"' } })).status).toBe(200);
  } finally { server.stop(true); }
})

test("rendered catalog cache is keyed by route and type only", async () => {
  const server = await serve(import.meta.dir + "/examples", 0, "127.0.0.1");
  try {
    const base = new URL("/api.json", server.url);
    const plain = await (await fetch(base)).text();
    // Unrelated query params do not change the view: same body and ETag.
    const noisy = await fetch(new URL("/api.json?utm_source=x", server.url));
    expect(noisy.headers.get("etag")).toBe((await fetch(base)).headers.get("etag"));
    expect(await noisy.text()).toBe(plain);
    // A different type is a different representation.
    const image = await fetch(new URL("/api.json?type=image", server.url));
    expect(await image.text()).not.toBe(plain);
  } finally { server.stop(true); }
})

test("concurrent catalog hits preserve route-specific bytes and validators", async () => {
  const server = await serve(import.meta.dir + "/examples", 0, "127.0.0.1", [{
    source: "tokenharborModels",
    load: async () => ({ id: "tokenharbor", models: {
      chat: { id: "chat", name: "模型✨" },
      audio: { id: "audio", name: "Audio", type: "audio" },
    } }),
  }]);
  try {
    const get = (path: string, etag?: string) => fetch(new URL(path, server.url), {
      headers: etag ? { "if-none-match": etag } : {},
    });
    const first = await get("/api.json");
    const tag = first.headers.get("etag")!;
    const body = await first.text();
    expect(body).toContain("模型✨");
    expect(tag).toBe('"' + Bun.SHA256.hash(body, "hex") + '"');
    await Promise.all(Array.from({ length: 12 }, async (_, i) => {
      if (i % 3 === 0) expect(await (await get("/api.json")).text()).toBe(body);
      else if (i % 3 === 1) expect(await (await get("/models.json", tag)).json())
        .toMatchObject({ "tokenharbor/chat": { name: "模型✨" } });
      else expect(await (await get("/catalog.json", tag)).json())
        .toMatchObject({ providers: JSON.parse(body), models: { "tokenharbor/chat": { name: "模型✨" } } });
    }));
    expect(await (await get("/models.json?type=missing")).json()).toEqual({});
    expect(await (await get("/models.json?type=other")).json()).toEqual({});
    expect(await (await get("/api.json?type=other")).json()).toMatchObject({ demo: { models: {} } });
    expect(await (await get("/models.json?type=audio")).json())
      .toMatchObject({ "tokenharbor/audio": { name: "Audio" } });
  } finally { server.stop(true); }
});

test("expiry transitions apply on the request after the boundary", async () => {
  // A timed free offer whose boundary passes between requests must vanish
  // (with its temporary cost) even though the provider snapshot is reused.
  const expiry = Date.now() + 60_000;
  const soon = new Date(expiry).toISOString();
  const server = await serve(import.meta.dir + "/examples", 0, "127.0.0.1", [{
    source: "tokenharborModels",
    load: async () => ({ id: "tokenharbor", models: {
      free: { id: "free", name: "Free", x_offer: { kind: "free", ends_at: soon },
        cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
    } }),
  }]);
  const clock = spyOn(Date, "now").mockReturnValue(expiry - 1);
  try {
    const url = new URL("/experimental/v2.0/api.json", server.url);
    const freeOf = (body: string) => JSON.parse(body).tokenharbor.models.free;
    expect(freeOf(await (await fetch(url)).text()).x_offer).toBeDefined();
    expect(freeOf(await (await fetch(url)).text()).cost).toBeDefined();
    // An uncached variant must not reset the deadline for the cached view.
    await (await fetch(new URL("/api.json?type=unknown", server.url))).text();
    clock.mockReturnValue(expiry);
    const after = freeOf(await (await fetch(url)).text());
    expect(after.x_offer).toBeUndefined();
    expect(after.cost).toBeUndefined();
  } finally { clock.mockRestore(); server.stop(true); }
})

test("snapshot expiry preserves source models and matches clone-based response bytes", async () => {
  const { catalogView, indexSnapshot, projectCatalog } = await import("./catalog");
  const past = "2000-01-01T00:00:00Z";
  const future = "2100-01-01T00:00:00Z";
  const sale = Object.freeze({ id: "sale", name: "Sale", cost: { text: { input: { price: 0 } } },
    x_offer: { ends_at: past }, x_subscriber_perk: { ends_at: future },
    x_promotion: { ends_at: past, list: { input: 2, output: 3 } } });
  const regular = { id: "regular", name: "Regular" };
  const source = { p: Object.freeze({ id: "p", models: Object.freeze({ sale, regular }) }) };
  const original = structuredClone(source);
  const snapshot = { ...source };
  expect(indexSnapshot(snapshot, Date.now(), new Set())).toBe(Date.parse(future));
  expect(snapshot.p.models.regular).toBe(regular);
  expect(snapshot.p.models.sale).not.toBe(sale);
  for (const path of ["/experimental/v2.0/api.json", "/api.json", "/models.json", "/catalog.json"]) {
    const url = new URL(path, "http://localhost");
    expect(JSON.stringify(projectCatalog(snapshot, url)))
      .toBe(JSON.stringify(catalogView(structuredClone(original), url)));
  }
  expect(source).toEqual(original);
});

test("an already-expired offer is stripped on every route and request", async () => {
  const server = await serve(import.meta.dir + "/examples", 0, "127.0.0.1", [{
    source: "tokenharborModels",
    load: async () => ({ id: "tokenharbor", models: {
      free: { id: "free", name: "Free", x_offer: { kind: "free", ends_at: "2000-01-01T00:00:00Z" },
        cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
    } }),
  }]);
  try {
    for (const path of ["/experimental/v2.0/api.json", "/api.json", "/experimental/v2.0/api.json"]) {
      const free = JSON.parse(await (await fetch(new URL(path, server.url))).text())
        .tokenharbor?.models?.free;
      expect(free?.x_offer).toBeUndefined();
      expect(free?.cost).toBeUndefined();
    }
  } finally { server.stop(true); }
})
