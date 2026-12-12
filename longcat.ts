import { textPricing } from "./promotion"
import { requestSource } from "./sources"

const modelId = "LongCat-2.5"

export function convertLongCat(html: string) {
  const page = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
  const sections = [...page.matchAll(/<h2\b[^>]*>\s*Pay-As-You-Go currently supports LongCat-2\.5\.\s*(?:<a\b[^>]*>[^<]*<\/a>\s*)?<\/h2>([\s\S]*?)(?=<h[1-6]\b|$)/g)]
  const tables = sections.flatMap(section => [...(section[1] ?? "").matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)])
  const rows = tables.map(table => (table[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
    .map(table => table.match(/^Item (Discounted Price \$\/1M Tokens(?: \(limited-time\))?|Price \$\/1M Tokens) Uncached Input \$(\d+(?:\.\d+)?) Cached Input \$(\d+(?:\.\d+)?) Output \$(\d+(?:\.\d+)?)$/))
    .filter(row => row !== null)
  const [row] = rows
  if (!row || rows.length !== 1) throw new Error("Missing or ambiguous LongCat-2.5 USD rates")
  const [, heading, input, cached, output] = row
  const rates = { input: Number(input), cache_read: Number(cached), output: Number(output) }
  if (!Object.values(rates).every(Number.isFinite)) throw new Error("Invalid LongCat-2.5 rates")
  return {
    id: "longcat", name: "LongCat", api: "https://api.longcat.chat/openai",
    npm: "@ai-sdk/openai-compatible", env: ["LONGCAT_API_KEY"],
    doc: "https://longcat.ai/platform/docs/pricing/longcat-2.5",
    models: {
      [modelId]: {
        id: modelId, name: modelId, type: "chat", ...textPricing(rates),
        ...(heading?.endsWith("(limited-time)") ? { x_offer: { kind: "discount" } } : {}),
      },
    },
  }
}

export async function fetchLongCat() {
  const response = await requestSource("longcatPricing", undefined)
  if (!response.ok) throw new Error("LongCat pricing HTTP " + response.status)
  return convertLongCat(await response.text())
}
