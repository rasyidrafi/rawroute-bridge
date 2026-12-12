import { expect, test } from "bun:test"
import { openDesignAccount } from "./opendesign"

const cookie = "session=fixture"
const identity = { workspaceId: "workspace-a", workspaceMemberId: "member-a" }
const subject = "workspace-a:member-a"
const base = "/workspaces/workspace-a"
const snapshot = base + "/billing/snapshot"
const periodEndsAt = "2026-12-30T08:02:05.000Z"

function fixture(routes: Record<string, unknown>, current: unknown = identity) {
  const requests: string[] = []
  const fetcher = (async (url: string, init: RequestInit) => {
    const endpoint = new URL(url)
    const path = endpoint.pathname.slice("/api/v1".length)
    requests.push(path)
    expect(endpoint.origin).toBe("https://amr-api.open-design.ai")
    expect(endpoint.pathname.startsWith("/api/v1/")).toBe(true)
    expect(init.method ?? "GET").toBe("GET")
    const headers = new Headers(init.headers)
    expect(headers.get("cookie")).toBe(cookie)
    expect(headers.get("x-vela-workspace-id")).toBe(path === "/workspaces/current" ? null : identity.workspaceId)
    if (path === "/workspaces/current") return Response.json(current)
    if (!Object.hasOwn(routes, path)) throw new Error("Unexpected fixture route")
    const value = routes[path]
    return value instanceof Response ? value : Response.json(value)
  }) as typeof fetch
  return { fetcher, requests }
}

test("reads shared billing after binding both workspace responses", async () => {
  const { fetcher, requests } = fixture({
    [snapshot]: {
      ...identity, billingMode: "shared", wallet: { balanceUsd: "1.0000" },
      plan: { tier: "go", currentPeriodEnd: periodEndsAt },
      designPlanWindows: [
        { kind: "5h", limitCredits: "50000", remainingCredits: "37500", resetsAt: null },
        { kind: "7d", limitCredits: "100", remainingCredits: "0", resetsAt: periodEndsAt },
      ],
    },
  })
  expect(await openDesignAccount(cookie, fetcher, subject)).toEqual({
    account: {
      available: "1.0000", currency: "USD", plan: "go", periodEndsAt,
      windows: [
        { label: "5 hours", unit: "credits", used: 12500, limit: 50000, remaining: 37500, percent: 25 },
        { label: "Weekly", unit: "credits", used: 100, limit: 100, remaining: 0, percent: 100, resets: periodEndsAt },
      ],
    },
    sections: { balance: "success", quota: "success", usage: "unavailable" },
    sectionErrors: [],
    partial: false,
  })
  expect(requests).toEqual(["/workspaces/current", snapshot])
})

test("rejects missing and mismatched workspace bindings before reading legacy data", async () => {
  const { fetcher, requests } = fixture({
    [snapshot]: { ...identity, workspaceMemberId: "other-member" },
  })
  await expect(openDesignAccount(cookie, fetcher)).rejects.toThrow("requires a bound workspace")
  expect(requests).toEqual([])
  await expect(openDesignAccount(cookie, fetcher, "other-workspace:member-a")).rejects.toThrow("did not match")
  expect(requests).toEqual(["/workspaces/current"])
  await expect(openDesignAccount(cookie, fetcher, subject)).rejects.toThrow("billing did not match")
  expect(requests.slice(1)).toEqual(["/workspaces/current", snapshot])
})

for (const workspaceType of ["personal", "team"]) {
  test(`reads legacy ${workspaceType} subscription, usage, and scoped wallet`, async () => {
    const team = workspaceType === "team"
    const subscription = team ? base + "/billing/team-subscription" : "/billing/summary"
    const { fetcher, requests } = fixture({
      [snapshot]: { ...identity, ...(team && { billingMode: "legacy" }) },
      [subscription]: team ? { planId: "team_plus", currentPeriodEnd: periodEndsAt } :
        { membershipTier: "other", subscriptionCurrentPeriodEnd: null, balanceUsd: "99.0000" },
      [base + "/wallet/balance"]: { balanceUsd: "-0.2500" },
      [base + "/billing/coding-plan-usage"]: {
        eligible: true, tier: "go",
        windows: [
          { durationSeconds: 18000, usedCredits: "10" },
          { durationSeconds: 604800, remainingCredits: "90", limitCredits: "100" },
          { durationSeconds: 3600, usedCredits: "1000" },
        ],
      },
    }, { ...identity, workspaceType })
    const result = await openDesignAccount(cookie, fetcher, subject)
    expect(result.account).toEqual({
      available: "-0.2500", currency: "USD", plan: team ? "team_plus" : "go",
      ...(team && { periodEndsAt }),
      windows: [
        { label: "5 hours", unit: "credits", used: 10 },
        { label: "Weekly", unit: "credits", used: 10, remaining: 90, limit: 100, percent: 10 },
      ],
    })
    expect(result.partial).toBe(false)
    expect(requests).toHaveLength(5)
    expect(requests).toContain(subscription)
  })
}

test("keeps the scoped wallet when legacy quota reads fail and omits absent fields", async () => {
  const { fetcher } = fixture({
    [snapshot]: { ...identity, billingMode: "legacy" },
    "/billing/summary": { membershipTier: identity.workspaceId, subscriptionCurrentPeriodEnd: null },
    [base + "/wallet/balance"]: { balanceUsd: "0" },
    [base + "/billing/coding-plan-usage"]: new Response(null, { status: 503 }),
  })
  const result = await openDesignAccount(cookie, fetcher, subject)
  expect(result.account).toEqual({ available: "0", currency: "USD" })
  expect(result.sections).toEqual({ balance: "success", quota: "unavailable", usage: "unavailable" })
  expect(result.sectionErrors).toMatchObject([{ section: "quota", code: "internal_error" }])
  expect(result.partial).toBe(true)
})

test("preserves explicit empty shared quota when the wallet is missing", async () => {
  const { fetcher } = fixture({
    [snapshot]: { ...identity, billingMode: "shared", designPlanWindows: [] },
  })
  const result = await openDesignAccount(cookie, fetcher, subject)
  expect(result.account).toEqual({ windows: [] })
  expect(result.sections).toEqual({ balance: "unavailable", quota: "success", usage: "unavailable" })
  expect(result.sectionErrors).toMatchObject([{ section: "balance", code: "malformed_response" }])
  expect(result.partial).toBe(true)
})
