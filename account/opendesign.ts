import { SessionRejected, sessionJSON } from "./session"
import type { ProviderAccount, ProviderAccountQuotaWindow, ProviderAccountResult } from "./types"

const api = "https://amr-api.open-design.ai/api/v1"
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
const decimal = (value: unknown): number | string | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value :
    typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? value : undefined

function timestamp(value?: string) {
  if (value && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))) return value
}

function windowQuota(item: Record<string, unknown>, kind: string, safeText: (value: unknown) => string | undefined): ProviderAccountQuotaWindow | undefined {
  const count = (value: unknown) => {
    const parsed = decimal(value)
    if (parsed === undefined) return undefined
    const number = Number(parsed)
    return Number.isFinite(number) && number >= 0 ? number : undefined
  }
  const limit = count(item.limitCredits)
  const remaining = count(item.remainingCredits)
  const used = count(item.usedCredits) ?? (limit !== undefined && remaining !== undefined && remaining <= limit ? limit - remaining : undefined)
  const resets = timestamp(safeText(item.resetsAt))
  if (limit === undefined && remaining === undefined && used === undefined && resets === undefined) return undefined
  const percent = limit && used !== undefined ? Math.min(100, used / limit * 100) : undefined
  return {
    label: kind === "5h" ? "5 hours" : "Weekly",
    unit: "credits",
    ...(limit !== undefined && { limit }),
    ...(remaining !== undefined && { remaining }),
    ...(used !== undefined && { used }),
    ...(percent !== undefined && { percent }),
    ...(resets !== undefined && { resets }),
  }
}

export async function openDesignAccount(cookie: string, fetcher = fetch, subject?: string): Promise<ProviderAccountResult> {
  const binding = /^([\w-]+):([\w-]+)$/.exec(subject ?? "")
  if (!binding || binding[0] !== subject) throw new Error("OpenDesign requires a bound workspace and member.")
  const workspaceId = binding[1]!
  const memberId = binding[2]!
  const matches = (data: Record<string, unknown>) => data.workspaceId === workspaceId && data.workspaceMemberId === memberId
  const current = record(await sessionJSON(api + "/workspaces/current", cookie, fetcher))
  if (!matches(current)) throw new SessionRejected("OpenDesign workspace or member did not match the binding.")

  if (record(current.permissions).canViewUsage === false) throw new Error("Usage access denied.")

  const base = "/workspaces/" + encodeURIComponent(workspaceId)
  const read = async (path: string) => record(await sessionJSON(api + path, cookie, fetcher, { workspace: workspaceId }))
  const snapshot = await read(base + "/billing/snapshot")
  if (!matches(snapshot)) throw new SessionRejected("OpenDesign billing did not match the binding.")

  // Only project display fields, and drop text that echoes a bound identifier or the session.
  const safeText = (value: unknown) => typeof value === "string" && value.trim()
    && !value.includes(workspaceId) && !value.includes(memberId) && !(cookie && value.includes(cookie))
    ? value : undefined
  const account: ProviderAccount = {}
  const sections: ProviderAccountResult["sections"] = { balance: "unavailable", quota: "unavailable", usage: "unavailable" }
  const sectionErrors: ProviderAccountResult["sectionErrors"] = []
  const sessionFailures = new Set<string>()
  const unavailable = (section: "balance" | "quota", transport: boolean) => sectionErrors.push({
    section,
    status: 502,
    code: sessionFailures.has(section) ? "session_rejected" : transport ? "internal_error" : "malformed_response",
    message: section === "balance" ? "OpenDesign wallet data is unavailable." : "OpenDesign quota data is unavailable.",
  })

  let wallet = record(snapshot.wallet)
  let plan = record(snapshot.plan)
  const billing = record(snapshot.billing)
  const nestedPlan = record(billing.plan)
  let windows = snapshot.designPlanWindows ?? billing.designPlanWindows
  let walletFailed = false
  let usageFailed = false
  let subscriptionFailed = false
  if (snapshot.billingMode === "legacy" || snapshot.billingMode == null) {
    const team = current.workspaceType === "team"
    const [usageResult, subscriptionResult, walletResult] = await Promise.allSettled([
      read(base + "/billing/coding-plan-usage"),
      read(team ? base + "/billing/team-subscription" : "/billing/summary"),
      read(base + "/wallet/balance"),
    ])
    if (walletResult.status === "rejected" && walletResult.reason instanceof SessionRejected) sessionFailures.add("balance")
    for (const part of [usageResult, subscriptionResult]) {
      if (part.status === "rejected" && part.reason instanceof SessionRejected) sessionFailures.add("quota")
    }
    const usage = usageResult.status === "fulfilled" ? usageResult.value : {}
    const subscription = subscriptionResult.status === "fulfilled" ? subscriptionResult.value : {}
    walletFailed = walletResult.status === "rejected"
    usageFailed = usageResult.status === "rejected"
    subscriptionFailed = subscriptionResult.status === "rejected"
    wallet = walletResult.status === "fulfilled" ? walletResult.value : {}
    plan = {
      tier: team ? subscription.planId : usage.tier ?? subscription.membershipTier,
      currentPeriodEnd: team ? subscription.currentPeriodEnd : subscription.subscriptionCurrentPeriodEnd,
    }
    windows = usage.eligible === false ? [] : usage.eligible === true && Array.isArray(usage.windows)
      ? usage.windows.map((value: unknown) => {
        const item = record(value)
        const kind = item.durationSeconds === 604800 ? "7d" :
          item.durationSeconds === 18000 && usage.tier === "go" ? "5h" : undefined
        return { ...item, kind }
      }) : undefined
  }

  const available = decimal(wallet.balanceUsd)
  if (available !== undefined) {
    account.available = available
    account.currency = "USD"
    sections.balance = "success"
  } else unavailable("balance", walletFailed)

  const name = safeText(plan.tier) ?? safeText(plan.name) ?? safeText(billing.planId) ?? safeText(snapshot.planId)
  if (name !== undefined) account.plan = name
  const periodEndsAt = timestamp(safeText(Object.hasOwn(plan, "currentPeriodEnd")
    ? plan.currentPeriodEnd : nestedPlan.currentPeriodEnd ?? billing.currentPeriodEnd))
  if (periodEndsAt !== undefined) account.periodEndsAt = periodEndsAt

  if (Array.isArray(windows)) {
    const items = windows.map(record)
    account.windows = ["5h", "7d"].flatMap(kind => {
      const item = items.find(candidate => candidate.kind === kind)
      const window = item && windowQuota(item, kind, safeText)
      return window ? [window] : []
    })
    if (items.length === 0 || account.windows.length) sections.quota = "success"
    else delete account.windows
  }
  if (sections.quota === "unavailable" || subscriptionFailed) unavailable("quota", usageFailed || subscriptionFailed)

  return { ...(current.workspaceType === "personal" && { sourceScope: "account" as const }), account, sections, sectionErrors, partial: sectionErrors.length > 0 }
}
