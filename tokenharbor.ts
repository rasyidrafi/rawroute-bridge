import { promotion, textPricing, type Rates } from "./promotion"
import { requestSource } from "./sources"

const origin = "https://tokenharbor.ai"
const tokenharbor = {
  id: "tokenharbor", name: "TokenHarbor", doc: origin + "/models",
  env: ["TOKENHARBOR_API_KEY"], api: origin + "/v1", npm: "@ai-sdk/openai-compatible",
}

type Row = Record<string, unknown>
type Offer = { kind: "free" | "discount"; ends_at?: string }
const object = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value)
const amount = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
const limit = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
const groups = ["rows", "otherRows", "freeRows"] as const

function findCatalog(html: string) {
  const chunks: string[] = []
  for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const push = /^\s*self\.__next_f\.push\(([\s\S]*)\)\s*;?\s*$/.exec(script[1]!)
    if (!push) continue
    const packet: unknown = JSON.parse(push[1]!)
    if (Array.isArray(packet) && packet[0] === 1 && typeof packet[1] === "string") chunks.push(packet[1])
  }

  const records = new Map<string, unknown>()
  for (const line of chunks.join("").split("\n")) {
    const frame = /^([0-9a-f]+):([\[{].*)\r?$/.exec(line)
    if (!frame) continue
    try { records.set(frame[1]!, JSON.parse(frame[2]!)) }
    catch { /* Other Flight frames are irrelevant to the catalog. */ }
  }

  const matches: Row[] = []
  const pending = [...records.values()]
  while (pending.length) {
    const value = pending.pop()
    if (object(value) && groups.every(key => Array.isArray(value[key]))) matches.push(value)
    else if (Array.isArray(value) || object(value)) {
      for (const child of Object.values(value)) pending.push(child)
    }
  }
  const [catalog] = matches
  if (!catalog || matches.length !== 1) throw new Error("Expected one TokenHarbor Flight catalog")

  // Flight can refer to another JSON value by record ID and own-property path.
  function resolve(value: unknown) {
    const seen = new Set<string>()
    while (typeof value === "string") {
      const ref = /^\$([0-9a-f]+)((?::[^:]+)*)$/.exec(value)
      if (!ref || seen.has(value)) return undefined
      seen.add(value)
      value = records.get(ref[1]!)
      for (const key of ref[2]!.slice(1).split(":").filter(Boolean)) {
        if (key === "props" && Array.isArray(value) && value[0] === "$") {
          value = value[3]
        } else {
          if (!(object(value) || Array.isArray(value)) || !Object.hasOwn(value, key)) return undefined
          value = (value as Row)[key]
        }
      }
    }
    return value
  }

  return { catalog, resolve }
}

function expiry(value: unknown) {
  if (value == null) return undefined
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw new Error("Invalid TokenHarbor expiry")
  return new Date(value).toISOString()
}

function tier(row: Row) {
  const entry = row.longContext
  if (!object(entry) || typeof entry.label !== "string" || typeof entry.rule !== "string") return undefined
  const inclusive = /^(\d+)K\+ tokens$/.exec(entry.label)
  const exclusive = /^Over (\d+)K tokens$/.exec(entry.label)
  const threshold = limit(Number((inclusive ?? exclusive)?.[1]) * 1000)
  const input = amount(entry.priceIn), output = amount(entry.priceOut)
  const comparison = inclusive ? `is ${inclusive[1]}K tokens or more` : `is over ${exclusive?.[1]}K tokens`
  if (!threshold || input == null || output == null ||
      !entry.rule.includes(`input (new, cache-hit and cache-write tokens together) ${comparison};`)) return undefined
  const when = { context: inclusive ? { gte: threshold } : { gt: threshold } }
  const read = amount(entry.cacheRead), write = amount(entry.cacheWrite)
  return { when, input, output, cache: read == null && write == null ? undefined : { read, write } }
}

function pricing(id: string, row: Row, now: number) {
  const input = amount(row.priceIn), output = amount(row.priceOut)
  if (input == null || output == null) return {}
  const cache = object(row.cache) ? row.cache : {}
  const current: Rates = { input, output, cache_read: amount(cache.read), cache_write: amount(cache.write) }
  const ends = expiry(row.freeUntil)
  if (ends && row.isFree === true && input === 0 && output === 0) {
    const listInput = amount(row.listIn), listOutput = amount(row.listOut)
    if (!id.endsWith(":free") && listInput != null && listOutput != null && (listInput > 0 || listOutput > 0) && row.longContext == null) {
      const list = { input: listInput, output: listOutput }
      return textPricing(current, promotion(current, list, ends), now)
    }
    if (now >= Date.parse(ends)) return {}
    const x_offer: Offer = { kind: "free", ends_at: ends }
    return { ...textPricing(current), x_offer }
  }
  const base = textPricing(current)
  if (row.longContext == null) return base
  const override = tier(row)
  if (!override) return {}
  return { cost: { text: {
    input: { ...base.cost.text.input, overrides: [{ when: override.when, price: override.input, cache: override.cache }] },
    output: { ...base.cost.text.output, overrides: [{ when: override.when, price: override.output }] },
  } } }
}

function modelId(row: Row) {
  if (typeof row.surface !== "string" || !row.surface || /\s/.test(row.surface))
    throw new Error("Invalid TokenHarbor model ID")
  return row.surface
}

export function convertTokenHarbor(html: string, now = Date.now()) {
  const { catalog, resolve } = findCatalog(html)
  const rows = new Map<string, Row>()
  for (const group of groups) {
    const seen = new Set<string>()
    for (const row of catalog[group] as unknown[]) {
      if (!object(row)) throw new Error("Invalid TokenHarbor model row")
      const id = modelId(row)
      const previous = rows.get(id)
      if (seen.has(id) || (previous && (group !== "freeRows" || previous.isFree !== true || row.isFree !== true ||
          previous.priceIn !== row.priceIn || previous.priceOut !== row.priceOut)))
        throw new Error("Ambiguous TokenHarbor model ID")
      seen.add(id)
      rows.set(id, { ...previous, ...row })
    }
  }
  if (!rows.size) throw new Error("Empty TokenHarbor catalog")

  const modalities = (value: unknown) => {
    const list = resolve(value)
    return Array.isArray(list) ? list.filter(v => typeof v === "string" && v !== "file")
      .map(v => v === "pdf" ? "application/pdf" : v) : undefined
  }
  const models: Record<string, unknown> = Object.create(null)
  function add(row: Row) {
    const id = modelId(row)
    if (Object.hasOwn(models, id)) throw new Error("Ambiguous TokenHarbor model ID")
    models[id] = {
      id, name: typeof row.label === "string" && row.label.trim() || id, type: "chat",
      limit: { context: limit(row.contextWindow), output: limit(row.maxOutput) },
      modalities: { input: modalities(row.inputModalities), output: modalities(row.outputModalities) },
      api: { "chat-completions": { base_url: tokenharbor.api, sdk: { aisdk: tokenharbor.npm } } },
      ...pricing(id, row, now),
    }
  }
  for (const row of rows.values()) {
    add(row)
    if (!Array.isArray(row.speedBuilds)) continue
    for (const build of row.speedBuilds) {
      if (!object(build)) throw new Error("Invalid TokenHarbor speed variant")
      add(build)
    }
  }
  return { ...tokenharbor, models }
}

export async function fetchTokenHarbor() {
  const response = await requestSource("tokenharborModels", undefined)
  if (!response.ok) throw new Error("TokenHarbor catalog HTTP " + response.status)
  return convertTokenHarbor(await response.text())
}
