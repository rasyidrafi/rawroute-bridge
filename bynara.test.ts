import { catalogView } from "./catalog";
import { expect, test } from "bun:test";
import { cachedBynara, convertPricing } from "./bynara";
import { serve } from "./index";

const chat = { alias: "a", display_name: "A", input_credit_per_1k: 10,
  output_credit_per_1k: 40, cache_read_credit_per_1k: 2, max_context_tokens: 32000,
  supports_pdf_input: true, reasoning: true };
const payload = { usd_to_idr: 20000, data: [chat, { alias: "b", supports_image_generation: true }] };

test("validates prices and restricts access by exact alias", () => {
  expect(Object.keys(convertPricing(payload, new Set(["a"])).models)).toEqual(["a"]);
  expect(() => convertPricing({ ...payload, usd_to_idr: 0 })).toThrow();
  expect(() => convertPricing({ ...payload, data: [chat, chat] })).toThrow();
  expect(convertPricing(payload, new Set()).models).toEqual({});
  expect(() => convertPricing({ ...payload, data: [] })).toThrow();
});

test("a successful access refresh removes every previously visible alias", async () => {
  const allowed = new Set(["a"]);
  const cache = cachedBynara(async () => convertPricing(payload, allowed));
  try {
    expect((await cache.get())?.models).toHaveProperty("a");
    allowed.clear();
    await cache.refresh();
    expect((await cache.get())?.models).toEqual({});
    allowed.add("unlisted");
    await cache.refresh();
    expect((await cache.get())?.models).toEqual({});
  } finally { cache.stop(); }
});

test("coalesces refreshes, retries and bounds stale responses", async () => {
  let time = 0, calls = 0;
  const cache = cachedBynara(async () => {
    if (++calls > 1) throw new Error();
    return convertPricing(payload);
  }, () => time);
  const [first, second] = await Promise.all([cache.get(), cache.get()]);
  expect(first).toBe(second);
  expect(calls).toBe(1);
  time = 300001;
  await Promise.all([cache.refresh(), cache.refresh()]);
  expect(await cache.get()).toBe(first);
  expect(await cache.get()).toBe(first);
  expect(calls).toBe(2);
  time = 3600001;
  expect(await cache.get()).toBeUndefined();
  cache.stop();
});

test("serves local and Bynara models across catalog formats", async () => {
  const server = await serve(import.meta.dir + "/examples", 0, "127.0.0.1", async () => convertPricing(payload));
  const get = async (path: string) => (await fetch(new URL(path, server.url))).json();
  try {
    expect(await get("/experimental/v2.0/api.json")).toMatchObject({
      demo: { id: "demo" }, bynara: { env: ["BYNARA_API_KEY"], models: {
        a: { limit: { context: 32000 }, modalities: { input: ["text", "application/pdf"] },
          cost: { text: { input: { price: 0.5, cache: { read: 0.1 } }, output: { price: 2 } } } },
        b: { type: "image" },
      } },
    });
    expect(await get("/api.json")).toMatchObject({ bynara: { models: {
      a: { reasoning: true, cost: { input: 0.5, cache_read: 0.1, output: 2 } },
    } } });
    expect(await get("/models.json")).not.toHaveProperty("bynara/b");
    expect(await get("/catalog.json?type=all")).toMatchObject({
      models: { "bynara/b": { type: "image" } }, providers: { bynara: { id: "bynara" } },
    });
    expect((await fetch(new URL("/logos/bynara.svg", server.url), { redirect: "manual" })).status).toBe(302);
  } finally { server.stop(true); }
});


test("promotions keep list rates and expire even without a successful refresh", () => {
  const provider = convertPricing({ ...payload, data: [{ ...chat, discount: {
    ends_at: "2099-01-01T12:00:00Z", list_input_credit_per_1k: 20,
    list_output_credit_per_1k: 50, list_cache_read_credit_per_1k: 4,
  } }] });
  const model = provider.models.a as any;
  expect(model.x_promotion.discount_percent).toEqual({ input: 50, output: 20, cache_read: 50 });
  expect(model.cost.text.input.overrides[0]).toMatchObject({
    when: { date: { gte: "2099-01-02" } }, price: 1, cache: { read: 0.2 },
  });
  const url = new URL("https://example.org/api.json");
  expect(catalogView({ bynara: provider }, url)).toMatchObject({
    bynara: { models: { a: { x_promotion: { list: { input: 1 } }, cost: { input: 0.5 } } } },
  });
  model.x_promotion.ends_at = "2000-01-01T00:00:00Z";
  catalogView({ bynara: provider }, url);
  expect(model.x_promotion).toBeUndefined();
  expect(model.cost.text.input.price).toBe(1);
});
