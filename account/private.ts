import { selectedModels } from "./access"
import { requestSource } from "../sources"
import type { ProviderAccount, ProviderAccountResult, ProviderAccountSection, ProviderAccountSectionErrorCode } from "./types"

type Row = Record<string, unknown>
const record = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {}
function decimal(value: unknown) {
  const n = typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value
  return typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : undefined
}

// Bynara returns decimal strings. Preserve even sub-micro balances on the wire.
function balanceValue(value: unknown) {
  if (typeof value === "string" && /^-?\d{1,30}(?:\.\d{1,20})?$/.test(value)) return value
  if (typeof value === "number") return decimal(value)
}

class ReadError extends Error {
  constructor(readonly status: number, readonly code: ProviderAccountSectionErrorCode) { super(code) }
}

async function json(pending: Promise<Response>, session = false) {
  const response = await pending
  if (session && ((response.status >= 300 && response.status < 400) || response.status === 401 || response.status === 403 || response.headers.get("content-type")?.includes("text/html")))
    throw new ReadError(response.status, "session_rejected")
  if (!response.ok) throw new ReadError(response.status, response.status === 429 ? "rate_limit_exceeded" : "internal_error")
  return record(await response.json().catch(() => undefined))
}

function malformed(): never { throw new ReadError(200, "malformed_response") }

export const sessionMessage = "The provider rejected the session. Update the session cookie and recreate the bridge."

function count(value: unknown) {
  const n = decimal(value)
  if (n === undefined || !Number.isSafeInteger(n) || n < 0) return malformed()
  return n
}

function timestamp(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:\d\d)$/.test(value)
      || !Number.isFinite(Date.parse(value))) return malformed()
  return new Date(value).toISOString()
}

function bynaraQuota(row: Row): ProviderAccount {
  const plan = typeof row.plan_name === "string" && row.plan_name.trim() ? row.plan_name : undefined
  const periodEndsAt = row.expires_at == null ? undefined : timestamp(row.expires_at)
  const resets = row.reset_at == null ? undefined : timestamp(row.reset_at)
  const windows: NonNullable<ProviderAccount["windows"]> = []
  if (row.buckets !== undefined) {
    if (!Array.isArray(row.buckets)) return malformed()
    for (const value of row.buckets) {
      const bucket = record(value)
      if (typeof bucket.class !== "string" || !bucket.class.trim()) return malformed()
      windows.push({
        label: bucket.class, unit: "tokens", resets, used: count(bucket.used),
        limit: bucket.cap_daily === null ? undefined : count(bucket.cap_daily),
        remaining: bucket.remaining === null ? undefined : count(bucket.remaining),
      })
    }
  }
  if (row.free_daily != null) windows.push({ label: "Free daily allowance", unit: "tokens", limit: count(row.free_daily), resets })
  if (row.rpm_limit != null) windows.push({ label: "Request rate", unit: "requests/min", limit: count(row.rpm_limit) })
  if (!plan && !periodEndsAt && !windows.length && !Array.isArray(row.buckets)) return malformed()
  return { plan, periodEndsAt, windows }
}

function bynaraOffers(data: unknown): NonNullable<ProviderAccount["offers"]> {
  if (!Array.isArray(data)) return malformed()
  const now = Date.now()
  return data.flatMap(value => {
    const row = record(value)
    const endsAt = timestamp(row.ends_at)
    if (Date.parse(endsAt) <= now) return []
    if (typeof row.name !== "string" || !row.name.trim() || !Array.isArray(row.models)
        || row.models.some(model => typeof model !== "string")) return malformed()
    const unavailable = (Array.isArray(row.unmet) && row.unmet.length > 0)
      || (row.closed !== "" && row.closed !== "claim")
    const state = unavailable ? "unavailable" : row.closed === "claim" ? "claimable" : row.claimed === true ? "joined" : "automatic"
    const percent = row.percent_uniform === true && typeof row.percent === "number" && Number.isInteger(row.percent) && row.percent >= 0 && row.percent <= 100
      ? row.percent : undefined
    return [{ name: row.name, state, endsAt, models: row.models, percent }]
  })
}

export async function bynaraAccount(key: string, cookie?: string, fetcher = fetch, subject?: string): Promise<ProviderAccountResult> {
  const result: ProviderAccountResult = {
    account: {}, sections: { balance: "unavailable", quota: "unavailable", usage: "unavailable" },
    sectionErrors: [], partial: false,
  }
  const { account, sections, sectionErrors } = result
  async function read(section: ProviderAccountSection, load: () => Promise<ProviderAccount>) {
    try {
      Object.assign(account, await load())
      sections[section] = "success"
    } catch (error) {
      const { status, code } = error instanceof ReadError ? error : new ReadError(0, "internal_error")
      sections[section] = "unavailable"
      sectionErrors.push({ section, status, code, message: code === "session_rejected" ? sessionMessage : "Unable to read this section." })
    }
  }
  const tasks = [read("access", async () => {
    return { accessibleModels: await selectedModels("bynaraModels", key, fetcher) }
  })]
  if (cookie) {
    const credential = { kind: "session", value: cookie } as const
    const session = (async () => {
      if (!subject) throw new ReadError(0, "session_rejected")
      const row = await json(requestSource("bynaraSession", credential, fetcher), true)
      const id = record(row.user).id
      if ((typeof id !== "string" && !Number.isSafeInteger(id)) || String(id) !== subject)
        throw new ReadError(200, "session_rejected")
    })()
    tasks.push(read("balance", async () => {
      await session
      const row = await json(requestSource("bynaraBalance", credential, fetcher), true)
      const available = balanceValue(row.available), balance = balanceValue(row.balance), reserved = balanceValue(row.held)
      if (available === undefined && balance === undefined && reserved === undefined) return malformed()
      return { currency: "IDR", available, balance, reserved }
    }))
    tasks.push(read("quota", async () => {
      await session
      return bynaraQuota(await json(requestSource("bynaraQuota", credential, fetcher), true))
    }))
    tasks.push(read("offers", async () => {
      await session
      const { data } = await json(requestSource("bynaraDiscounts", credential, fetcher), true)
      return { offers: bynaraOffers(data) }
    }))
  }
  await Promise.all(tasks)
  result.partial = sectionErrors.length > 0
  return result
}

export async function openrouterAccount(managementKey: string, fetcher = fetch): Promise<ProviderAccountResult> {
  const row = await json(requestSource("openrouterCredits", { kind: "management", value: managementKey }, fetcher))
  const { total_credits, total_usage } = record(row.data)
  const purchased = decimal(total_credits), used = decimal(total_usage)
  if (purchased === undefined || used === undefined) return malformed()
  return {
    account: { currency: "USD", available: purchased - used, charge: used, usageScope: "organization" },
    sections: { balance: "success", quota: "unavailable", usage: "success" },
    sectionErrors: [], partial: false,
  }
}

// The key's spending cap and the organization's credit balance are independent.
export async function openrouterKeyAccount(key: string, fetcher: typeof fetch): Promise<ProviderAccountResult> {
  const response = await json(requestSource("openrouterKey", { kind: "inference", value: key }, fetcher))
  const data = record(response.data)
  if (data.is_management_key === true || data.is_provisioning_key === true) return malformed()
  const charge = decimal(data.usage)
  const limit = decimal(data.limit)
  const remaining = decimal(data.limit_remaining)
  const windows: NonNullable<ProviderAccount["windows"]> = []
  if (limit !== undefined || remaining !== undefined) {
    const interval = ["daily", "weekly", "monthly"].find(v => v === data.limit_reset)
    windows.push({ label: interval ? "Key budget (" + interval + ")" : "Key budget", unit: "USD", limit, remaining })
  }
  const free = record(data.free_model_daily_requests)
  const amount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined
  const daily = { limit: amount(free.limit), remaining: amount(free.remaining), used: amount(free.used) }
  if (Object.values(daily).some(value => value !== undefined)) windows.push({ label: "Daily free models", unit: "requests", ...daily })
  if (charge === undefined && !windows.length) return malformed()
  return {
    account: { currency: "USD", charge, usageScope: "visible-to-key", windows },
    sections: { balance: "unavailable", quota: windows.length ? "success" : "unavailable", usage: charge === undefined ? "unavailable" : "success" },
    sectionErrors: [], partial: false,
  }
}
