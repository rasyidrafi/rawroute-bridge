import { promotion, textPricing, type Rates } from "./promotion"
import { catalogJSON } from "./sources"

// Kenari overview announcement. The allowance is shared by a subscribed
// workspace. Keep its paid fallback and any independent promotion intact.
export const qwenPerk = {
  model: "qwen4-35b-a3b-uncensored", daily_tokens: 10_000_000,
  ends_at: "2026-12-18T00:00:00.000Z", reset_utc_hour: 0,
} as const

const kenari = {
  id: "kenari", name: "Kenari", api: "https://kenari.id/v1", doc: "https://kenari.id/docs",
  npm: "@ai-sdk/openai-compatible", env: ["KENARI_API_KEY"],
}
const types = new Map([
  ["chat", "chat"], ["images", "image"], ["videos", "video"], ["music", "audio"],
  ["audio_speech", "speech"], ["audio_transcription", "transcription"],
])
type Row = Record<string, unknown>
function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Kenari entry")
  return value as Row
}
function positive(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
}
function modalities(value: unknown) {
  return Array.isArray(value) ? value.filter(v => typeof v === "string" && v !== "file")
    .map(v => v === "pdf" ? "application/pdf" : v) : undefined
}

function tokenPricing(item: Row, usd: (n: unknown) => number, now: number) {
  if (item.free === true) return textPricing({ input: 0, output: 0 }, undefined)
  const optional = (n: unknown) => n == null ? undefined : usd(n)
  const rates = (v: Row): Rates => ({
    input: usd(v.price_in_micro_idr_per_1m), output: usd(v.price_out_micro_idr_per_1m),
    cache_read: optional(v.price_cached_micro_idr_per_1m), cache_write: optional(v.price_cache_write_micro_idr_per_1m),
  })
  const current = rates(item)
  const tiers = Array.isArray(item.price_tiers) ? item.price_tiers.map(row) : []
  if (item.promo != null) {
    const promo = row(item.promo)
    const start = positive(promo.starts_at), end = positive(promo.ends_at)
    if (!start || !end || end <= start || tiers.length > 0)
      throw new Error("Unsupported Kenari promotion schedule")
    const list = rates(row(promo.original))
    list.cache_read ??= current.cache_read
    list.cache_write ??= current.cache_write
    if (now < start * 1000 || now >= end * 1000) return textPricing(list, undefined)
    const offer = promotion(current, list, new Date(end * 1000).toISOString())
    if (!Object.keys(offer.discount_percent).length) throw new Error("Invalid Kenari promotion")
    return textPricing(current, offer, now)
  }
  if (!tiers.length) return textPricing(current, undefined)
  const overrides = tiers.map(tier => {
    const gt = positive(tier.above_input_tokens)
    if (!gt) throw new Error("Invalid Kenari context tier")
    return {
      when: { context: { gt } },
      input: usd(tier.input_micro_idr_per_1m), output: usd(tier.output_micro_idr_per_1m),
      cache: { read: optional(tier.cached_input_micro_idr_per_1m), write: optional(tier.cache_write_micro_idr_per_1m) },
    }
  })
  const { input, output } = textPricing(current, undefined).cost.text
  return { cost: { text: {
    input: { ...input, overrides: overrides.map(t => ({ when: t.when, price: t.input, cache: t.cache })) },
    output: { ...output, overrides: overrides.map(t => ({ when: t.when, price: t.output })) },
  } } }
}

function mediaPricing(item: Row, usd: (n: unknown) => number) {
  if (!Array.isArray(item.pricing_lines) || item.pricing_lines.length !== 1 || item.promo != null) return {}
  const line = row(item.pricing_lines[0])
  const price = usd(line.micro_idr)
  if (line.unit === "image") return { cost: { image: { output: { unit: "image", price } } } }
  if (line.unit === "second" && line.endpoint === "videos") return { cost: { video: { output: { unit: "second", price } } } }
  if (line.unit === "second" && line.endpoint === "audio_transcription") return { cost: { audio: { input: { unit: "second", price } } } }
  return {}
}

export function convertKenari(catalog: unknown, pricing: unknown, now = Date.now()) {
  const { data } = row(catalog)
  const { items, usd_idr_rate: rate } = row(pricing)
  if (!Array.isArray(data) || !data.length || !Array.isArray(items) || typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0)
    throw new Error("Invalid Kenari feed")
  const usd = (amount: unknown) => {
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) throw new Error("Invalid Kenari amount")
    return amount / 1_000_000 / rate
  }
  const prices = new Map<string, Row>()
  for (const item of items.map(row)) {
    if (typeof item.model !== "string" || prices.has(item.model)) throw new Error("Ambiguous Kenari price")
    prices.set(item.model, item)
  }
  const models: Record<string, unknown> = Object.create(null)
  for (const model of data.map(row)) {
    const id = model.id
    if (typeof id !== "string" || !id.trim() || Object.hasOwn(models, id)) throw new Error("Ambiguous Kenari alias")
    const type = Array.isArray(model.endpoints) && types.get(model.endpoints[0])
    if (!type) continue
    const item = prices.get(id)
    const io = row(model.modalities)
    const api = type === "image" ? "images" : type === "video" ? "videos" : type === "transcription" ? "transcriptions" : "chat-completions"
    models[id] = {
      id, name: typeof model.name === "string" && model.name.trim() || id, type,
      limit: { context: positive(model.context_length), output: positive(model.max_output_tokens) },
      modalities: { input: modalities(io.input), output: modalities(io.output) },
      capabilities: {
        tools: typeof model.tool_call === "boolean" ? { supported: model.tool_call } : undefined,
        reasoning: typeof model.reasoning === "boolean" ? { supported: model.reasoning } : undefined,
      },
      api: { [api]: { base_url: kenari.api, sdk: { aisdk: kenari.npm } } },
      ...(id === qwenPerk.model && now < Date.parse(qwenPerk.ends_at) ? { x_subscriber_perk: qwenPerk } : {}),
      ...(item ? type === "chat" ? tokenPricing(item, usd, now) : mediaPricing(item, usd) : {}),
    }
  }
  if (!Object.keys(models).length || !Object.keys(models).some(id => prices.has(id))) throw new Error("Empty Kenari catalog")
  return { ...kenari, models }
}

export async function fetchKenari() {
  const [catalog, pricing] = await Promise.all([catalogJSON("kenariModels"), catalogJSON("kenariPricing")])
  return convertKenari(catalog, pricing)
}
