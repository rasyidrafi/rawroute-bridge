import { requestSource } from "../sources"
import { SessionRejected, sessionJSON } from "./session"
import type { ProviderAccountQuotaWindow, ProviderAccountResult, ProviderAccountSectionError } from "./types"

const summaryURL = "https://longcat.ai/api/pay/quota/metering/token-packs/summary"
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0

function expiryText(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return
  // Validate the calendar components without assigning a timezone to the provider's text.
  const iso = value.replace(" ", "T") + ".000Z"
  const date = new Date(iso)
  if (Number.isFinite(date.getTime()) && date.toISOString() === iso && !value.startsWith("0000")) return value
}

export async function boundLongcatAccount(cookie: string, fetcher: typeof fetch, subject?: string) {
  if (!subject) throw new SessionRejected()
  const response = await requestSource("longcatSession", { kind: "session", value: cookie }, fetcher)
  if (response.status >= 500 || response.status === 429) throw new Error("LongCat identity unavailable")
  if (!response.ok || response.headers.get("content-type")?.includes("text/html")) throw new SessionRejected()
  const identity = record(await response.json())
  const user = record(identity?.data)?.userId
  if (identity?.code !== 0 || !count(user) || user <= 0 || String(user) !== subject) throw new SessionRejected()
  return longcatAccount(cookie, fetcher)
}

export async function longcatAccount(cookie: string, fetcher = fetch): Promise<ProviderAccountResult> {
  function failure(status: number, code: ProviderAccountSectionError["code"], message: string): ProviderAccountResult {
    return {
      account: {},
      sections: { balance: "unavailable", quota: "unavailable", usage: "unavailable" },
      sectionErrors: [{ section: "quota", status, code, message }],
      partial: true,
    }
  }

  const malformed = () => failure(200, "malformed_response", "LongCat returned a malformed token pack summary.")
  let raw: unknown
  try {
    raw = await sessionJSON(summaryURL, cookie, fetcher, { post: true })
  } catch (error) {
    if (error instanceof SessionRejected) return failure(401, "session_rejected", "LongCat rejected the session.")
    if (error instanceof SyntaxError) return malformed()
    return failure(0, "internal_error", "Unable to read the LongCat token pack.")
  }
  const response = record(raw)
  if (response?.code === 401 || response?.code === 403)
    return failure(response.code, "session_rejected", "LongCat rejected the session.")
  const data = record(response?.data)
  if (response?.code !== 0 || !Array.isArray(data?.otherLots)) return malformed()

  const windows: ProviderAccountQuotaWindow[] = []
  if (data.currentLot !== null) {
    const lot = record(data.currentLot)
    if (!lot) return malformed()
    const { consumedToken: used, totalToken: limit, remainingToken: remaining, expireTime } = lot
    if (!count(used) || !count(limit) || !count(remaining) || used > limit || remaining > limit) return malformed()
    const expiresText = expiryText(expireTime)
    if (expireTime != null && expiresText === undefined) return malformed()
    windows.push({
      label: "Current token pack",
      unit: "tokens",
      used,
      limit,
      remaining,
      ...(limit > 0 ? { percent: Math.round(used / limit * 100) } : {}),
      ...(expiresText ? { expiresText } : {}),
    })
  }
  return {
    account: { windows },
    sections: { balance: "unavailable", quota: "success", usage: "unavailable" },
    sectionErrors: [],
    partial: false,
  }
}
