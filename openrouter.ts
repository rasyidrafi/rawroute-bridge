import { discountRates } from "./promotion"
import { catalogJSON } from "./sources"

const openrouter = {
  id: "openrouter", name: "OpenRouter", api: "https://openrouter.ai/api/v1",
  doc: "https://openrouter.ai/docs", npm: "@openrouter/ai-sdk-provider", env: ["OPENROUTER_API_KEY"],
}

// Nous publishes the same wire format on its own inference host.
const nous = {
  id: "nous", name: "Nous Portal", api: "https://inference-api.nousresearch.com/v1",
  doc: "https://portal.nousresearch.com/api-docs", npm: "@ai-sdk/openai-compatible", env: ["NOUS_API_KEY"],
}

type Row = Record<string, unknown>

function object(value: unknown): Row | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined
}

function pick(row: Row, keys: readonly string[]) {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]))
}

const metadata = [
  "alias_target", "architecture", "benchmarks", "canonical_slug", "context_length",
  "created", "default_parameters", "endpoints", "expiration_date", "hugging_face_id",
  "is_open_weight", "knowledge_cutoff", "links", "per_request_limits", "reasoning",
  "supported_parameters", "supported_voices", "top_provider",
]
const priceFields = [
  "prompt", "completion", "input_cache_read", "input_cache_write", "input_cache_write_1h",
  "audio", "audio_output", "image", "image_output", "image_token", "input_audio_cache",
  "internal_reasoning", "request", "web_search", "discount",
]
const overrideConditions = ["min_prompt_tokens", "utc_days", "utc_start", "utc_end"]

function sourcePricing(value: unknown) {
  const pricing = object(value)
  if (!pricing) return value === null ? null : undefined
  const result = pick(pricing, priceFields)
  if (Array.isArray(pricing.overrides)) {
    result.overrides = pricing.overrides.map(value => {
      const override = object(value)
      return override && pick(override, [...priceFields, ...overrideConditions])
    })
  } else if (pricing.overrides === null) {
    result.overrides = null
  }
  return result
}

function perMillion(value: unknown) {
  if (typeof value !== "string" || !/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return
  const price = Number(value) * 1_000_000
  if (Number.isFinite(price) && (price > 0 || /^0*(?:\.0*)?(?:e[+-]?\d+)?$/i.test(value))) return price
}

function tokenCost(pricing: Row | null | undefined) {
  if (!pricing || (pricing.discount != null && pricing.discount !== 0)) return
  const input = perMillion(pricing.prompt)
  const output = perMillion(pricing.completion)
  const read = perMillion(pricing.input_cache_read)
  const write = perMillion(pricing.input_cache_write)
  const cache = read === undefined && write === undefined ? undefined : { read, write }
  if (input === undefined && output === undefined && !cache) return
  return { text: {
    input: input === undefined && !cache ? undefined : { price: input, cache },
    output: output === undefined ? undefined : { price: output },
  } }
}

function nousRates(row: Row | undefined) {
  if (!row) return
  const input = perMillion(row.prompt), output = perMillion(row.completion)
  if (input === undefined || output === undefined) return
  return { input, output, cache_read: perMillion(row.input_cache_read), cache_write: perMillion(row.input_cache_write) }
}

function nousOffer(pricing: Row | null | undefined) {
  if (!pricing || (pricing.discount != null && pricing.discount !== 0) || (Array.isArray(pricing.overrides) && pricing.overrides.length)) return
  const current = nousRates(pricing)
  if (!current) return
  const list = nousRates(object(pricing.original))
  const rates = list && discountRates(current, list)
  if (!current.input && !current.output) return { kind: "free", ...rates }
  if (rates && Object.keys(rates.discount_percent).length) return { kind: "discount", ...rates }
}

function convertCatalog(payload: unknown, provider: typeof openrouter) {
  const data = object(payload)?.data
  if (!Array.isArray(data) || !data.length) throw new Error(`Empty or invalid ${provider.name} catalog`)

  const models: Record<string, unknown> = Object.create(null)
  for (const value of data) {
    const model = object(value)
    const id = model?.id
    if (!model || typeof id !== "string" || !id.trim() || Object.hasOwn(models, id))
      throw new Error(`Invalid or duplicate ${provider.name} model ID`)

    const architecture = object(model.architecture)
    const topProvider = object(model.top_provider)
    const parameters = Array.isArray(model.supported_parameters) ? model.supported_parameters : undefined
    const endpoints = Array.isArray(model.endpoints) ? model.endpoints : undefined
    const pricing = sourcePricing(model.pricing)
    const original = object(object(model.pricing)?.original)
    if (provider === nous && pricing && original) pricing.original = pick(original, priceFields)
    models[id] = {
      id,
      name: typeof model.name === "string" ? model.name : id,
      description: typeof model.description === "string" ? model.description : undefined,
      type: endpoints?.length === 1 && endpoints[0] === "/api/v1/batches" ? "batch" : "chat",
      open_weights: typeof model.is_open_weight === "boolean" ? model.is_open_weight : undefined,
      limit: { context: model.context_length, output: topProvider?.max_completion_tokens },
      modalities: { input: architecture?.input_modalities, output: architecture?.output_modalities },
      capabilities: {
        tools: parameters && { supported: parameters.includes("tools") },
        reasoning: parameters && { supported: parameters.includes("reasoning") || parameters.includes("include_reasoning") },
        temperature: parameters?.includes("temperature"),
      },
      api: endpoints?.includes("/api/v1/chat/completions")
        ? { "chat-completions": { base_url: provider.api, sdk: { aisdk: provider.npm } } }
        : undefined,
      cost: tokenCost(pricing),
      x_offer: provider === nous ? nousOffer(pricing) : undefined,
      [`x_${provider.id}`]: { ...pick(model, provider === nous ? [...metadata, "aliases", "frontier", "synthesizedFreeVariant"] : metadata), pricing },
    }
  }
  return { ...provider, models }
}

export function convertOpenRouter(payload: unknown) {
  return convertCatalog(payload, openrouter)
}

export function convertNous(payload: unknown) {
  return convertCatalog(payload, nous)
}

export async function fetchNous() {
  return convertNous(await catalogJSON("nousModels"))
}

export async function fetchOpenRouter(): Promise<{ id: string; models: Record<string, unknown> }> {
  return convertOpenRouter(await catalogJSON("openrouterModels"))
}
