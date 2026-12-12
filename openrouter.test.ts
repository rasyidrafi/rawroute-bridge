import { expect, test } from "bun:test"
import { convertNous, convertOpenRouter } from "./openrouter"

function convert(data: unknown[]) {
  return JSON.parse(JSON.stringify(convertOpenRouter({ data })))
}

test("preserves exact model IDs, aliases, and public metadata", () => {
  const id = "~Publisher/Model:free"
  const row = {
    id, name: "Publisher: Model (free)", description: "Public description",
    canonical_slug: "publisher/model-20261201", alias_target: "publisher/model",
    context_length: 100_000, created: 1796083200, is_open_weight: false,
    architecture: { input_modalities: ["file", "text"], output_modalities: ["text"] },
    top_provider: { max_completion_tokens: 8192 },
    supported_parameters: ["tools", "reasoning"], endpoints: ["/api/v1/chat/completions"],
    pricing: { prompt: "0", completion: "0" },
    account: { key: "private" },
  }

  const { id: provider, models } = convert([row, { id: "publisher/model" }])
  expect(provider).toBe("openrouter")
  expect(Object.keys(models)).toEqual([id, "publisher/model"])
  expect(models[id]).toMatchObject({
    id, name: row.name, description: row.description, open_weights: false,
    limit: { context: 100_000, output: 8192 },
    modalities: { input: ["file", "text"], output: ["text"] },
    capabilities: { tools: { supported: true }, reasoning: { supported: true } },
    cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    api: { "chat-completions": { base_url: "https://openrouter.ai/api/v1" } },
    x_openrouter: { canonical_slug: row.canonical_slug, alias_target: row.alias_target, created: row.created },
  })
  expect(models[id].x_promotion).toBeUndefined()
  expect(models[id].x_openrouter.account).toBeUndefined()
})

test("normalizes explicit base token and cache rates and retains conditional and other prices", () => {
  const pricing = {
    prompt: "0.000002", completion: "8e-6", input_cache_read: "0", input_cache_write: ".000004",
    input_cache_write_1h: "0.000005", image: "0.07", request: "0.01",
    overrides: [
      { min_prompt_tokens: 200_000, prompt: "0.00003" },
      { utc_start: 100, utc_end: 200, completion: "0.000003" },
    ],
  }
  const { models } = convert([{ id: "publisher/model:batch", pricing, endpoints: ["/api/v1/batches"] }])
  const model = models["publisher/model:batch"]
  expect(model.cost).toEqual({ text: { input: { price: 2, cache: { read: 0, write: 4 } }, output: { price: 8 } } })
  expect(model.x_openrouter.pricing).toEqual(pricing)
  expect(model.api).toBeUndefined()
  expect(model.type).toBe("batch")
})

test("keeps missing, null, dynamic, and invalid rates distinct from zero", () => {
  const { models } = convert([
    { id: "missing" },
    { id: "null", pricing: null },
    { id: "openrouter/auto", pricing: { prompt: "-1", completion: "-1" } },
    { id: "mixed", pricing: { prompt: null, completion: "0", input_cache_read: "-9", input_cache_write: "" } },
    { id: "invalid", pricing: { prompt: "Infinity", completion: "1e-999" } },
    { id: "discounted", pricing: { prompt: "0.000001", completion: "0.000001", discount: 0.5 } },
  ])
  expect(models.missing.x_openrouter).not.toHaveProperty("pricing")
  expect(models.null.x_openrouter.pricing).toBeNull()
  expect(models["openrouter/auto"].x_openrouter.pricing).toEqual({ prompt: "-1", completion: "-1" })
  expect(models.mixed.x_openrouter.pricing).toEqual({
    prompt: null, completion: "0", input_cache_read: "-9", input_cache_write: "",
  })
  expect(models.mixed.cost).toEqual({ text: { output: { price: 0 } } })
  for (const id of ["missing", "null", "openrouter/auto", "invalid", "discounted"]) {
    expect(models[id].cost).toBeUndefined()
    expect(models[id].x_promotion).toBeUndefined()
  }
})

test("rejects empty feeds and duplicate IDs and handles dictionary property names", () => {
  expect(() => convertOpenRouter({ data: [] })).toThrow()
  expect(() => convertOpenRouter({ data: [{ id: "x" }, { id: "x" }] })).toThrow()
  expect(convert([{ id: "__proto__" }]).models.__proto__.id).toBe("__proto__")
})

test("Nous keeps its own endpoint, prices and public metadata", () => {
  const id = "publisher/model:free"
  const provider = convertNous({ data: [{
    id, pricing: { prompt: "0.000002", completion: "0" }, endpoints: ["/api/v1/chat/completions"],
    frontier: true, balance: 123,
  }] })
  expect(provider.id).toBe("nous")
  expect(provider.models[id]).toMatchObject({
    id, api: { "chat-completions": { base_url: "https://inference-api.nousresearch.com/v1" } },
    cost: { text: { input: { price: 2 }, output: { price: 0 } } },
    x_nous: { frontier: true },
  })
  expect(JSON.stringify(provider)).not.toMatch(/balance|openrouter/)
  expect(() => convertNous({ data: [] })).toThrow("Nous Portal")
})

test("Nous distinguishes verified discounts, free variants and ordinary pricing without guessing expiry", () => {
  const original = { prompt: "0.000001", completion: "0.000004", private: "hidden" }
  const { models } = convertNous({ data: [
    { id: "sale", expiration_date: "2099-01-01", pricing: { prompt: "0.0000001", completion: "0.000002", original } },
    { id: "sale:free", pricing: { prompt: "0", completion: "0" } },
    { id: "normal", pricing: { ...original, original } },
  ] })
  expect(models.sale).toMatchObject({ x_offer: { kind: "discount", list: { input: 1, output: 4 },
    discount_percent: { input: 90, output: 50 } } })
  expect(models["sale:free"]).toMatchObject({ x_offer: { kind: "free" } })
  expect(JSON.stringify(models.normal)).not.toContain("x_offer")
  expect(JSON.stringify(models)).not.toMatch(/hidden|ends_at/)
})
