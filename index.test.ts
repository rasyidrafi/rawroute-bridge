import { expect, test } from "bun:test";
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
