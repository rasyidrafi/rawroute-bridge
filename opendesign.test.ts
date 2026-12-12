import { expect, test } from "bun:test"
import { convertOpenDesign } from "./opendesign"

const haiku = {
  model: "claude-haiku-5.5",
  publicModelId: "public_model_claude_haiku_5_5",
  apiWalletRate: { publicModelId: "public_model_claude_haiku_5_5", multiplier: "1.0", version: "default-1" },
  pricing: {
    unit: "1m_tokens", currency: "USD", input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125,
    longContext: { inputTokensAbove: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
  },
}

const deepseek = {
  model: "deepseek-v4.1-flash",
  publicModelId: "public_model_deepseek_v4_1_flash",
  pricing: { unit: "1m_tokens", currency: "USD", input: 0.3, output: 1.2, cacheRead: 0.006 },
}

test("uses request model IDs and preserves USD per million token rates", () => {
  const provider = convertOpenDesign({ data: [haiku, deepseek] })
  expect(provider.id).toBe("opendesign")
  expect(Object.keys(provider.models)).toEqual([haiku.model, deepseek.model])
  expect(provider.models[deepseek.model]).toMatchObject({
    id: deepseek.model,
    api: { "chat-completions": { base_url: "https://amr-link.open-design.ai/v1" } },
    cost: { text: { input: { price: 0.3, cache: { read: 0.006 } }, output: { price: 1.2 } } },
  })
  expect(JSON.stringify(provider.models[deepseek.model])).not.toContain('"write"')
})

test("applies long-context rates above the published input threshold", () => {
  const { models } = convertOpenDesign({ data: [haiku] })
  const when = { context: { gt: 100_000 } }
  expect(models[haiku.model]).toMatchObject({ cost: { text: {
    input: {
      price: 0.1,
      cache: { read: 0.01, write: 0.125 },
      overrides: [{ when, price: 0.5, cache: { read: 0.05, write: 0.625 } }],
    },
    output: { price: 0.5, overrides: [{ when, price: 2.5 }] },
  } } })
})

test("omits unsupported prices and only uses the public USD rates", () => {
  const { models } = convertOpenDesign({ data: [
    { ...haiku, apiWalletRate: { multiplier: "0.8" }, discountPercent: 20, marketPrice: { input: 1, output: 5 } },
    { model: "credit-priced", pricing: { ...deepseek.pricing, currency: "credits" } },
    { model: "unsupported-unit", pricing: { ...deepseek.pricing, unit: "request" } },
    { model: "unknown-tier", pricing: { ...haiku.pricing, longContext: { inputTokensAbove: 100_000 } } },
    { model: "unpriced" },
  ] })
  expect(models[haiku.model]).toMatchObject({ cost: { text: { input: { price: 0.1 } } } })
  expect(models[haiku.model]).not.toHaveProperty("x_promotion")
  for (const id of ["credit-priced", "unsupported-unit", "unknown-tier", "unpriced"]) {
    expect(models[id]).toHaveProperty("id", id)
    expect(models[id]).not.toHaveProperty("cost")
  }
})

test("rejects malformed feeds and duplicate inference IDs", () => {
  expect(() => convertOpenDesign({ data: [] })).toThrow("Invalid OpenDesign pricing feed")
  expect(() => convertOpenDesign({ data: [haiku, haiku] })).toThrow("duplicate OpenDesign model ID")
})
