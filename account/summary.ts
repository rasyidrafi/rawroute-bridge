import { qwenPerk } from "../kenari"
import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"
import type { AccountResponse, ProviderAccount, ProviderAccountQuotaWindow } from "./types"

const labels = ["Daily allowance", "Request rate", "Current token pack", "5 hours", "Weekly", "Free models", "Pass", "Daily tokens"]
const units = ["tokens", "requests/min", "credits", "requests", "USD"]
export const summaryProviders = ["kenari", "bynara", "tokenharbor", "longcat", "opendesign"]
export const summaryMessage = "Usage summary unavailable. Check the signed-in browser and the summary sync."

function invalid(): never { throw new Error(summaryMessage) }

function record(value: unknown, fields: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some(k => !fields.includes(k))) return invalid()
  return value as Record<string, unknown>
}

function timestamp(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/.test(value)
    || !Number.isFinite(Date.parse(value))) return invalid()
  return new Date(value).toISOString()
}

function window(value: unknown): ProviderAccountQuotaWindow {
  const row = record(value, ["label", "unit", "used", "limit", "remaining", "percent", "resets", "expiresText"])
  if (typeof row.label !== "string" || !labels.includes(row.label) ||
    typeof row.unit !== "string" || !units.includes(row.unit)) return invalid()
  const result: ProviderAccountQuotaWindow = { label: row.label, unit: row.unit }
  for (const key of ["used", "limit", "remaining", "percent"] as const) {
    const amount = row[key]
    if (amount === undefined) continue
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 ||
      amount > (key === "percent" ? 100 : Number.MAX_SAFE_INTEGER)) return invalid()
    result[key] = amount
  }
  if (Object.keys(result).length === 2) return invalid()
  if (row.resets !== undefined) result.resets = timestamp(row.resets)
  if (row.expiresText !== undefined) {
    if (typeof row.expiresText !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(row.expiresText)) return invalid()
    result.expiresText = row.expiresText
  }
  return result
}

// The signed-in host supplies display values only. It cannot choose another
// provider, key, price, URL, credential, or which local row receives them.
export function parseSummary(value: unknown, provider: string, now = Date.now()) {
  const row = record(value, ["provider", "scope", "capturedAt", "account"])
  if (!summaryProviders.includes(provider) || row.provider !== provider ||
    !(row.scope === "account" || (provider === "opendesign" && row.scope === "organization"))) return invalid()
  const capturedAt = timestamp(row.capturedAt)
  const age = now - Date.parse(capturedAt)
  if (age < 0 || age >= 3600000) return invalid()
  if (provider === "kenari") {
    const raw = record(row.account, ["windows"])
    if (!Array.isArray(raw.windows) || raw.windows.length > 1) return invalid()
    const account: ProviderAccount = { offers: [] }
    if (raw.windows.length) {
      const daily = window(raw.windows[0])
      const reset = Date.parse(daily.resets ?? "")
      if (daily.label !== "Daily tokens" || daily.unit !== "tokens" || daily.limit !== qwenPerk.daily_tokens ||
          daily.used === undefined || !Number.isSafeInteger(daily.used) || daily.used > daily.limit ||
          reset !== (Math.floor(now / 86400000) + 1) * 86400000 || now >= Date.parse(qwenPerk.ends_at)) return invalid()
      account.offers = [{
        name: "Qwen4 35B A3B Uncensored", state: "automatic", models: [qwenPerk.model], endsAt: qwenPerk.ends_at,
        daily: { limit: daily.limit, remaining: daily.limit - daily.used, resets: daily.resets!,
          staleAt: new Date(Math.min(reset, Date.parse(capturedAt) + 3600000)).toISOString() },
      }]
    }
    return { account, source: { capturedAt, access: "snapshot" as const, scope: "account" as const } }
  }
  const raw = record(row.account, ["currency", "balance", "available", "reserved", "windows"])
  const account: ProviderAccount = {}
  for (const key of ["balance", "available", "reserved"] as const) {
    const v = raw[key]
    if (v === undefined) continue
    const currency = provider === "bynara" ? "IDR" : "USD"
    if (provider === "longcat" || raw.currency !== currency || (typeof v !== "string" && typeof v !== "number")) return invalid()
    if (typeof v === "string" ? !/^-?\d{1,30}(?:\.\d{1,20})?$/.test(v)
      : typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER) return invalid()
    account[key] = v
    account.currency = currency
  }
  if (raw.windows !== undefined) {
    if (!Array.isArray(raw.windows) || raw.windows.length > 64) return invalid()
    account.windows = raw.windows.map(window)
  }
  if (!account.currency && !account.windows?.length) return invalid()
  const source = { capturedAt, access: "snapshot" as const, scope: row.scope as "account" | "organization" }
  return { account, source }
}

export async function readSummary(provider: string, directory = process.env.BRIDGE_USAGE_DIR) {
  if (!directory || !summaryProviders.includes(provider)) return invalid()
  const file = await open(join(directory, provider + ".json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 65536 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) return invalid()
    return parseSummary(JSON.parse(await file.readFile("utf8")), provider)
  } finally {
    await file.close()
  }
}

export function addSummary(response: AccountResponse, provider: string, summary?: ReturnType<typeof parseSummary>) {
  const { account, sections, provenance, sectionErrors } = response
  if (provider === "kenari") {
    if (summary?.account.offers?.length) {
      account.offers = summary.account.offers
      sections.offers = "success"
      provenance.offers = summary.source
    }
    return
  }
  const expected = provider === "longcat" ? ["quota"] as const : provider === "tokenharbor" ? ["balance"] as const : ["balance", "quota"] as const
  for (const section of expected) {
    if (sections[section] === "success") continue
    if (summary && (section === "balance" ? summary.account.currency : summary.account.windows?.length)) {
      if (section === "balance") {
        const { windows: _, ...balance } = summary.account
        Object.assign(account, balance)
      } else account.windows = summary.account.windows
      sections[section] = "success"
      provenance[section] = summary.source
    } else {
      sectionErrors.push({ section, status: 503, code: "summary_unavailable", message: summaryMessage })
    }
  }
  response.partial = sectionErrors.length > 0
}
