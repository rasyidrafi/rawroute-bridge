import { catalogJSON, sources } from "./sources"
import { discountRates, promotion, textPricing, type Rates } from "./promotion"

const provider = {
  id: "tokenrouter", name: "TokenRouter", api: "https://api.tokenrouter.com/v1",
  doc: "https://www.tokenrouter.com/docs/tokenrouter-feature-guide/",
  npm: "@ai-sdk/openai-compatible", env: ["TOKENROUTER_API_KEY"],
}
type Row = Record<string, unknown>
type Campaign = { percent: number; end?: string }

function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid TokenRouter row")
  return value as Row
}

function amount(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid TokenRouter price")
  return Number(value.toPrecision(12))
}

// The public models page keeps its campaign data in a versioned asset.
// Read only exact model lists and literal labels. Never execute remote code.
export function campaigns(script: string, now: number) {
  const found = new Map<string, Campaign>()
  const dates = new Map(Array.from(script.matchAll(/([\w$]+)="(\d{4}-\d\d-\d\dT[^"]+)"/g), m => [m[1], m[2]]))
  for (const block of script.split(/\b[\w$]+=\{id:/).slice(1)) {
    const header = block.slice(0, block.indexOf("defaultBenefit:"))
    if (!/\benabled:!0\b/.test(header)) continue
    const names = /modelNames:(\[[^\]]+\])/.exec(header)?.[1]
    const label = /defaultBenefit:\{type:"discount",label:"([\d.]+)\s*% off"/.exec(block)
    if (!names || !label) continue
    const percent = Number(label[1])
    if (!(percent > 0 && percent < 100)) continue
    const date = (field: string) => {
      const match = new RegExp(field + ':(?:"([^"]+)"|([\\w$]+))').exec(header)
      if (!match) return
      return Date.parse(match[1] ?? dates.get(match[2]) ?? "")
    }
    const start = date("startsAt"), end = date("endAt")
    if (start !== undefined && !(now >= start) || end !== undefined && !(now < end)) continue
    for (const id of JSON.parse(names)) if (typeof id === "string")
      found.set(id.toLowerCase(), { percent, end: end ? new Date(end).toISOString() : undefined })
  }
  return found
}

async function campaignScript() {
  const page = new URL(sources.tokenrouterPage.url)
  async function read(path: string) {
    const response = await fetch(new URL(path, page), { redirect: "error", signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw new Error("TokenRouter site HTTP " + response.status)
    return response.text()
  }
  const main = (await read(page.pathname)).match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1]
  if (!main) throw new Error("Missing TokenRouter page asset")
  const asset = (await read(main)).match(/assets\/CampaignModal-[\w-]+\.js/)?.[0]
  if (!asset) throw new Error("Missing TokenRouter campaign asset")
  return read("/" + asset)
}

function schedule(item: Row, tiers: Row) {
  const input = amount(amount(item.model_ratio) * 2)
  const multiply = (ratio: unknown) => amount(input * amount(ratio))
  const base: Rates = { input, output: multiply(item.completion_ratio),
    cache_read: item.cache_ratio == null ? undefined : multiply(item.cache_ratio),
    cache_write: item.create_cache_ratio == null ? undefined : multiply(item.create_cache_ratio) }
  const levels = new Map<number, Partial<Rates>>()
  for (const key of ["input", "output", "cache_read", "cache_write"] as const) {
    const rows = tiers[key]
    if (!Array.isArray(rows)) continue
    for (const value of rows) {
      const tier = row(value)
      const min = amount(tier.minTokens)
      if (!Number.isSafeInteger(min)) throw new Error("Invalid TokenRouter threshold")
      const rates = levels.get(min) ?? {}
      rates[key] = amount(tier.pricePerUnit)
      levels.set(min, rates)
    }
  }
  Object.assign(base, levels.get(0))
  levels.delete(0)
  let current = base
  const overrides = [...levels].sort(([a], [b]) => a - b).map(([gt, changes]) => {
    current = { ...current, ...changes }
    return { when: { context: { gt } }, ...current }
  })
  return { base, overrides }
}

function prices(item: Row, tiers: Row, campaign: Campaign | undefined, now: number) {
  if (item.quota_type === 1) return {
    cost: item.tags === "Image" ? { image: { output: { unit: "image", price: amount(item.model_price) } } } : undefined,
    x_tokenrouter: { price_per_request: amount(item.model_price) },
    x_offer: campaign && { kind: "discount", percent: campaign.percent, ends_at: campaign.end },
  }
  if (item.quota_type !== 0) throw new Error("Unknown TokenRouter billing unit")
  const { base, overrides } = schedule(item, tiers)
  const free = !base.input && !base.output && !base.cache_read && !base.cache_write && !overrides.length
  if (free) base.cache_read = base.cache_write = 0
  const list = campaign && !free ? Object.fromEntries(Object.entries(base).map(([key, value]) =>
    [key, value == null ? undefined : amount(value / (1 - campaign.percent / 100))])) as Rates : undefined
  if (campaign?.end && list && !overrides.length)
    return textPricing(base, promotion(base, list, campaign.end), now)
  const { input, output } = textPricing(base).cost.text
  return {
    x_offer: free ? { kind: "free" } : list ? { kind: "discount", ...discountRates(base, list), ends_at: campaign?.end } : undefined,
    cost: { text: {
      input: { ...input, overrides: overrides.map(t => ({ when: t.when, price: t.input, cache: { read: t.cache_read, write: t.cache_write } })) },
      output: { ...output, overrides: overrides.map(t => ({ when: t.when, price: t.output })) },
    } },
  }
}

export function convertTokenRouter(payload: unknown, script: string, now = Date.now()) {
  const response = row(payload)
  if (response.success !== true || !Array.isArray(response.data) || !response.data.length || row(response.group_ratio).default !== 1)
    throw new Error("Invalid TokenRouter public pricing")
  const tiers = row(response.tiered_pricing ?? {})
  const offers = campaigns(script, now)
  const models: Record<string, unknown> = Object.create(null)
  for (const value of response.data) {
    const item = row(value)
    const id = item.model_name
    if (typeof id !== "string" || !id.trim() || Object.hasOwn(models, id)) throw new Error("Invalid TokenRouter model ID")
    const tag = typeof item.tags === "string" ? item.tags.trim() : ""
    const type = tag === "Video" ? "video" : tag === "Image" ? "image" : tag === "Embedding" ? "embedding" : "chat"
    models[id] = { id, name: id, type, ...prices(item, row(tiers[id] ?? {}), offers.get(id.toLowerCase()), now) }
  }
  return { ...provider, models }
}

export async function fetchTokenRouter() {
  const [payload, script] = await Promise.all([catalogJSON("tokenrouterPricing"), campaignScript()])
  return convertTokenRouter(payload, script)
}
