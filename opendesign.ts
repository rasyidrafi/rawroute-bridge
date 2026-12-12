import { textPricing } from "./promotion"
import { catalogJSON } from "./sources"

const opendesign = {
  id: "opendesign",
  name: "OpenDesign",
  api: "https://amr-link.open-design.ai/v1",
  doc: "https://open-design.ai/help/cloud-api/",
  npm: "@ai-sdk/openai-compatible",
  env: ["OPENDESIGN_API_KEY"],
}

type Row = Record<string, unknown>

function row(value: unknown): Row | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Row
}

function amount(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
}

function rates(pricing: Row) {
  const input = amount(pricing.input)
  const output = amount(pricing.output)
  if (input === undefined || output === undefined) return
  return {
    input,
    output,
    cache_read: amount(pricing.cacheRead),
    cache_write: amount(pricing.cacheWrite),
  }
}

function tokenPricing(pricing: Row | undefined) {
  if (pricing?.unit !== "1m_tokens" || pricing.currency !== "USD") return
  const base = rates(pricing)
  if (!base) return

  const { cost } = textPricing(base)
  if (pricing.longContext == null) return cost

  const tier = row(pricing.longContext)
  const gt = tier?.inputTokensAbove
  const long = tier && rates(tier)
  if (typeof gt !== "number" || !Number.isSafeInteger(gt) || gt <= 0 || !long) return

  const when = { context: { gt } }
  const { input, output } = textPricing(long).cost.text
  return { text: {
    input: { ...cost.text.input, overrides: [{ when, price: input.price, cache: input.cache }] },
    output: { ...cost.text.output, overrides: [{ when, price: output.price }] },
  } }
}

export function convertOpenDesign(payload: unknown) {
  const data = row(payload)?.data
  if (!Array.isArray(data) || !data.length) throw new Error("Invalid OpenDesign pricing feed")

  const models: Record<string, unknown> = Object.create(null)
  for (const value of data) {
    const item = row(value)
    const id = item?.model
    if (typeof id !== "string" || !id.trim() || Object.hasOwn(models, id))
      throw new Error("Invalid or duplicate OpenDesign model ID")

    const cost = tokenPricing(row(item?.pricing))
    models[id] = {
      id,
      name: id,
      type: "chat",
      modalities: { input: ["text"], output: ["text"] },
      api: { "chat-completions": { base_url: opendesign.api, sdk: { aisdk: opendesign.npm } } },
      ...(cost && { cost }),
    }
  }
  return { ...opendesign, models }
}

export async function fetchOpenDesign() {
  return convertOpenDesign(await catalogJSON("opendesignPricing"))
}
