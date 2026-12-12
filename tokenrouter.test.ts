import { expect, test } from "bun:test"
import { convertTokenRouter } from "./tokenrouter"

const now = Date.parse("2026-12-12T12:00:00Z")
const model = { model_name: "vendor/Model", model_ratio: 0.25, completion_ratio: 4, quota_type: 0,
  cache_ratio: 0.1, create_cache_ratio: 1.25 }
const payload = { success: true, data: [model], group_ratio: { default: 1 } }
const script = 'p={id:a,enabled:!0,modelNames:["vendor/Model"],defaultBenefit:{type:"discount",label:"50% off",originalPriceRate:2}}'

test("TokenRouter current rates are already discounted, including cache reads and writes", () => {
  const result = convertTokenRouter(payload, script, now)
  expect(result.models[model.model_name]).toMatchObject({
    cost: { text: { input: { price: 0.5, cache: { read: 0.05, write: 0.625 } }, output: { price: 2 } } },
    x_offer: { kind: "discount", list: { input: 1, output: 4, cache_read: 0.1, cache_write: 1.25 },
      discount_percent: { input: 50, output: 50, cache_read: 50, cache_write: 50 } },
  })
})

test("TokenRouter excludes disabled, future, expired, and unrelated campaigns", () => {
  for (const variant of ['enabled:!1', 'enabled:!0,startsAt:"2099-01-01"', 'enabled:!0,endAt:"2020-01-01"', 'enabled:!0,endAt:unknown']) {
    expect(convertTokenRouter(payload, script.replace("enabled:!0", variant), now).models[model.model_name]).not.toHaveProperty("x_promotion")
    expect(JSON.stringify(convertTokenRouter(payload, script.replace("enabled:!0", variant), now))).not.toContain("x_offer")
  }
  expect(JSON.stringify(convertTokenRouter(payload, script.replace("vendor/Model", "vendor/Model-fast"), now))).not.toContain("x_offer")
  const dated = script.replace("enabled:!0", 'enabled:!0,endAt:"2026-12-31T23:59:59+08:00"')
  expect(convertTokenRouter(payload, dated, now).models[model.model_name]).toMatchObject({
    x_promotion: { ends_at: "2026-12-31T15:59:59.000Z", list: { input: 1, output: 4 } },
  })
})

test("free tokens, paid media and context tiers stay distinct", () => {
  const result = convertTokenRouter({ ...payload, data: [model, { ...model, model_name: "free", model_ratio: 0 },
    { model_name: "video", tags: "Video", quota_type: 1, model_ratio: 0, model_price: 2 }],
    tiered_pricing: { [model.model_name]: { input: [{ minTokens: 0, pricePerUnit: 1 }, { minTokens: 100, pricePerUnit: 3 }] } },
  }, "", now)
  expect(result.models.free).toMatchObject({ x_offer: { kind: "free" }, cost: { text: { input: { price: 0 }, output: { price: 0 } } } })
  expect(result.models.video).toMatchObject({ type: "video", x_tokenrouter: { price_per_request: 2 } })
  expect(JSON.stringify(result.models.video)).not.toContain("free")
  expect(result.models[model.model_name]).toMatchObject({ cost: { text: {
    input: { price: 1, overrides: [{ when: { context: { gt: 100 } }, price: 3 }] },
  } } })
  expect(() => convertTokenRouter({ ...payload, data: [model, model] }, "", now)).toThrow()
  expect(() => convertTokenRouter({ ...payload, data: [{ ...model, model_ratio: -1 }] }, "", now)).toThrow()
})
