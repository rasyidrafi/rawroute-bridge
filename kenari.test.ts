import { expect, test } from "bun:test"
import { catalogView } from "./catalog"
import { convertKenari } from "./kenari"

const model = { id: "sale", name: "Sale", endpoints: ["chat"], modalities: { input: ["text", "pdf"], output: ["text"] }, context_length: 8192 }
const base = { price_in_micro_idr_per_1m: 18_000_000_000, price_out_micro_idr_per_1m: 36_000_000_000,
  price_cached_micro_idr_per_1m: 1_800_000_000, price_cache_write_micro_idr_per_1m: 9_000_000_000 }
const sale = { model: "sale", ...base, promo: { starts_at: 100, ends_at: 200, percent_off: 50, original: {
  ...base, price_in_micro_idr_per_1m: 36_000_000_000, price_out_micro_idr_per_1m: 48_000_000_000,
  price_cache_write_micro_idr_per_1m: 18_000_000_000,
} } }
const payload = { items: [sale], usd_idr_rate: 18000 }

test("Kenari uses the effective price once and derives each percent from original rates", () => {
  const provider = convertKenari({ data: [model] }, payload, 100000)
  expect(provider.models.sale).toMatchObject({
    modalities: { input: ["text", "application/pdf"] }, limit: { context: 8192 },
    cost: { text: { input: { price: 1, cache: { read: 0.1, write: 0.5 } }, output: { price: 2 } } },
    x_promotion: { ends_at: "1970-01-01T00:03:20.000Z", list: { input: 2, cache_write: 1 },
      discount_percent: { input: 50, output: 25, cache_write: 50 } },
  })
  catalogView({ kenari: provider }, new URL("https://local/experimental/v2.0/api.json"))
  expect(provider.models.sale).toMatchObject({ cost: { text: { input: { price: 2, cache: { write: 1 } } } }, x_promotion: undefined })
  for (const now of [99999, 200000]) {
    const snapshot = convertKenari({ data: [model] }, payload, now)
    expect(snapshot.models.sale).toMatchObject({ x_promotion: undefined, cost: { text: { input: { price: 2 } } } })
  }
})

test("exact IDs, free models, missing prices and long context are independent", () => {
  const models = convertKenari({ data: [model, { ...model, id: "FREE" }, { ...model, id: "other" }] }, {
    ...payload, items: [{ model: "sale", ...base, price_tiers: [{ above_input_tokens: 1000, input_micro_idr_per_1m: 36_000_000_000, output_micro_idr_per_1m: 72_000_000_000 }] },
      { model: "FREE", free: true }, { model: "pricing-only", ...base }],
  }).models
  expect(Object.keys(models)).toEqual(["sale", "FREE", "other"])
  expect(models.FREE).toMatchObject({ cost: { text: { input: { price: 0 } } } })
  expect(models.other).not.toHaveProperty("cost")
  expect(models.sale).toMatchObject({ cost: { text: { input: { overrides: [{ when: { context: { gt: 1000 } }, price: 2 }] } } } })
  expect(() => convertKenari({ data: [model] }, { ...payload, usd_idr_rate: 0 })).toThrow()
  expect(() => convertKenari({ data: [model] }, { ...payload, items: [sale, sale] })).toThrow()
  expect(() => convertKenari({ data: [model] }, { ...payload, items: [{ ...sale, price_in_micro_idr_per_1m: null }] })).toThrow()
})

test("subscriber allowance expires independently from Qwen paid pricing", () => {
  const id = "qwen4-35b-a3b-uncensored"
  const catalog = { data: [{ ...model, id }] }
  const prices = { ...payload, items: [{ model: id, ...base }] }
  const end = Date.parse("2026-12-18T00:00:00Z")
  const active = convertKenari(catalog, prices, end - 1).models[id]
  expect(active).toMatchObject({ x_subscriber_perk: { daily_tokens: 10_000_000, reset_utc_hour: 0 },
    cost: { text: { input: { price: 1 }, output: { price: 2 } } } })
  expect(convertKenari(catalog, prices, end).models[id]).not.toHaveProperty("x_subscriber_perk")
})
