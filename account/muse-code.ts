import { SessionRejected, sessionJSON } from "./session"
import type { ProviderAccountQuotaWindow, ProviderAccountResult, ProviderAccountSectionError } from "./types"

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined

function weightedCount(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return
  const count = Number(value)
  if (Number.isSafeInteger(count)) return count
}

function weeklyReset(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return
  const date = new Date(value * 1000)
  if (Number.isFinite(date.getTime())) return date.toISOString()
}

export async function museCodeAccount(cookie: string, fetcher = fetch, subject?: string): Promise<ProviderAccountResult> {
  function failure(status: number, code: ProviderAccountSectionError["code"], message: string): ProviderAccountResult {
    return {
      account: {},
      sections: { balance: "unavailable", quota: "unavailable", usage: "unavailable" },
      sectionErrors: [{ section: "quota", status, code, message }],
      partial: true,
    }
  }

  if (!subject || !/^\d+$/.test(subject))
    return failure(400, "internal_error", "Muse Code requires a bound numeric team ID.")

  const malformed = () => failure(200, "malformed_response", "Muse Code returned malformed quota data.")
  let raw: unknown
  try {
    raw = await sessionJSON(`https://dev.meta.ai/api/portal/teams/${subject}/subscription-quota`, cookie, fetcher)
  } catch (error) {
    if (error instanceof SessionRejected) return failure(401, "session_rejected", "Muse Code rejected the session.")
    if (error instanceof SyntaxError) return malformed()
    return failure(0, "internal_error", "Unable to read Muse Code quota.")
  }

  const quota = record(record(raw)?.subscription_quota)
  if (!quota) return malformed()
  const windows: ProviderAccountQuotaWindow[] = []
  for (const period of ["window", "weekly"] as const) {
    const rawUsed = quota[`${period}_weighted_used`]
    const rawLimit = quota[`${period}_weighted_limit`]
    if (rawUsed == null && rawLimit == null) continue
    const used = weightedCount(rawUsed)
    const limit = weightedCount(rawLimit)
    if (used === undefined || limit === undefined) return malformed()

    const duration = quota.window_duration_secs
    if (period === "window" && duration != null && duration !== 18000) return malformed()
    const label = period === "weekly" ? "Weekly" : duration === 18000 ? "5 hours" : "Current window"
    const resets = period === "weekly" ? weeklyReset(quota.weekly_resets_at) : undefined
    if (period === "weekly" && quota.weekly_resets_at != null && !resets) return malformed()

    windows.push({
      label,
      unit: "weighted tokens",
      used,
      limit,
      ...(limit > 0 ? { percent: Number(BigInt(used) * 1000000n / BigInt(limit)) / 10000 } : {}),
      ...(resets ? { resets } : {}),
    })
  }
  if (!windows.length) return malformed()

  const tier = quota.tier
  const plan = typeof tier === "string" && tier.trim() && !tier.includes(subject) && !(cookie && tier.includes(cookie)) ? tier : undefined
  return {
    account: { ...(plan ? { plan } : {}), windows },
    sections: { balance: "unavailable", quota: "success", usage: "unavailable" },
    sectionErrors: [],
    partial: false,
  }
}
