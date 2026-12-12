import { promotion, textPricing } from "./promotion"
import { requestSource } from "./sources"

const modelId = "muse-ember-1.1"
// The notice gives a December 8 start date and Pacific Time for the cutoff.
const startsAt = Date.parse("2026-12-08T00:00:00-08:00")
const endsAt = "2026-12-15T23:59:00-08:00"
const freeNotice = "Muse Ember 1.1 ( muse-ember-1.1 ) is free on Model API from December 8 until 11:59pm Pacific Time on December 15, 2026. After that, the rates below apply."

export function convertMeta(html: string, now = Date.now()) {
  const page = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
  const rows = [...page.matchAll(/Muse Ember 1\.1 \( muse-ember-1\.1 \) rates: Usage Standard mode \(per 1M tokens\) Cached input \$(\d+\.\d+) Input \$(\d+\.\d+) Output \$(\d+\.\d+)(?= )/g)]
  const [row] = rows
  if (!row || rows.length !== 1) throw new Error("Missing or ambiguous Meta Ember 1.1 rates")
  const [, cached, input, output] = row
  const list = { input: Number(input), cache_read: Number(cached), output: Number(output) }
  if (!Object.values(list).every(rate => Number.isFinite(rate) && rate > 0))
    throw new Error("Invalid Meta Ember 1.1 rates")

  // Require the dated, model-specific notice above the rates on each successful read.
  const active = now >= startsAt && now < Date.parse(endsAt) && page.slice(0, row.index).includes(freeNotice)
  const free = { input: 0, cache_read: 0, output: 0 }
  const pricing = active ? textPricing(free, promotion(free, list, endsAt), now) : textPricing(list)
  return {
    id: "meta", name: "Meta", api: "https://api.meta.ai/v1", npm: "@ai-sdk/openai", env: ["META_MODEL_API_KEY"],
    doc: "https://dev.meta.ai/docs/pricing-rate-limits",
    models: { [modelId]: { id: modelId, name: "Muse Ember 1.1", type: "chat", ...pricing } },
  }
}

export async function fetchMeta() {
  const response = await requestSource("metaPricing", undefined)
  if (!response.ok) throw new Error("Meta pricing HTTP " + response.status)
  return convertMeta(await response.text())
}
