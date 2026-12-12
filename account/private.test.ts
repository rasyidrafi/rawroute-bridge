import { expect, test } from "bun:test"
import { account, capabilities } from "./index"
import { bynaraAccount } from "./private"
import { bindings } from "./bindings"
import { publisherCredential, requestSource, sources } from "../sources"

const key = "selected-test-key"
const cookie = "session=cookie-secret; other=another-secret"
const subject = "test-account-subject"
const management = "management-test-key"
const digest = Bun.SHA256.hash(key, "hex")
const target = "workspace/instance/selected/" + digest
const env = {
  BYNARA_ONE_BINDING: target, BYNARA_ONE_SESSION_COOKIE: cookie, BYNARA_ONE_SUBJECT: subject,
  OPENROUTER_ONE_BINDING: target.replace("/selected/", "/managed/"), OPENROUTER_ONE_MANAGEMENT_KEY: management,
}
const config = bindings(env)
const base = { "X-Workspace-Id": "workspace", "X-Provider-Id": "instance", "X-Key-Id": "selected" }
function request(provider: string, overrides = {}) {
  return new Request("http://localhost/v1/account", { headers: {
    ...base, ...(provider === "openrouter" && { "X-Key-Id": "managed" }), "X-Account-Provider": provider,
    ...(provider === "bynara" ? { authorization: "Bearer " + key } : { "X-Key-Digest": digest }),
    ...overrides,
  } })
}
function stub(handler: (url: string, headers: Headers) => Response) {
  const calls: string[] = []
  const fetcher = (async (url, init) => {
    calls.push(String(url))
    expect(init?.cache).toBe("no-store")
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(init?.redirect).toBe(new Headers(init?.headers).has("cookie") ? "manual" : "error")
    return handler(String(url), new Headers(init?.headers))
  }) as typeof fetch
  return { calls, fetcher }
}

test("private model access, balance and quota keep different scopes and credentials", async () => {
  const { fetcher, calls } = stub((url, headers) => {
    if (url === sources.bynaraModels.url) {
      expect(headers.get("authorization")).toBe("Bearer " + key)
      expect(headers.has("cookie")).toBe(false)
      return Response.json({ data: [{ id: "abc", price: 999, private: cookie }] })
    }
    expect(headers.get("cookie")).toBe(cookie)
    expect(headers.has("authorization")).toBe(false)
    if (url === sources.bynaraSession.url) return Response.json({ user: { id: subject } })
    expect(calls).toContain(sources.bynaraSession.url)
    if (url === sources.bynaraDiscounts.url) return Response.json({ data: [] })
    if (url === sources.bynaraBalance.url) return Response.json({ available: "0", balance: "12.500000001" })
    return Response.json({
      rpm_limit: 40, plan_name: "Basic", free_daily: 100,
      reset_at: "2030-07-05T07:00:00+07:00", expires_at: "2030-08-01T00:00:00Z",
      buckets: [
        { class: "standard", cap_daily: 1000, used: 200, remaining: 800 },
        { class: "premium", cap_daily: null, used: 20, remaining: null },
      ],
    })
  })
  const res = await account(request("bynara"), config, fetcher)
  expect(calls.sort()).toEqual([
    sources.bynaraSession.url, sources.bynaraBalance.url, sources.bynaraQuota.url, sources.bynaraModels.url, sources.bynaraDiscounts.url,
  ].sort())
  expect(res.headers.get("cache-control")).toBe("no-store")
  const text = await res.text()
  expect(text).not.toContain("secret")
  expect(text).not.toContain(key)
  expect(JSON.parse(text)).toMatchObject({
    account: {
      available: "0", balance: "12.500000001", accessibleModels: ["abc"], offers: [],
      plan: "Basic", periodEndsAt: "2030-08-01T00:00:00.000Z",
    },
    provenance: { balance: { scope: "account", access: "session" }, access: { scope: "key", access: "inference" } },
    partial: false,
  })
  expect(JSON.parse(text).account.windows).toEqual([
    { label: "standard", unit: "tokens", limit: 1000, used: 200, remaining: 800, resets: "2030-07-05T00:00:00.000Z" },
    { label: "premium", unit: "tokens", used: 20, resets: "2030-07-05T00:00:00.000Z" },
    { label: "Free daily allowance", unit: "tokens", limit: 100, resets: "2030-07-05T00:00:00.000Z" },
    { label: "Request rate", limit: 40, unit: "requests/min" },
  ])
})

test("a missing mapping never borrows another account or writes a key filter to the public catalog", async () => {
  for (const field of Object.keys(base)) {
    const { calls, fetcher } = stub(() => Response.json({ data: [] }))
    const res = await account(request("bynara", { [field]: "other" }), config, fetcher)
    expect(calls).toEqual([sources.bynaraModels.url])
    expect(await res.json()).toMatchObject({ account: { accessibleModels: [] }, partial: false })
  }
  const { fetcher } = stub((_, headers) => {
    expect(headers.has("authorization")).toBe(false)
    expect(headers.has("cookie")).toBe(false)
    return Response.json({})
  })
  await requestSource("bynaraPricing", undefined, fetcher)
  // @ts-expect-error public operations cannot receive a session
  expect(() => requestSource("bynaraPricing", { kind: "session", value: cookie }, fetcher)).toThrow()
})

test("expired or redirected sessions preserve the key results and never follow a login", async () => {
  for (const status of [401, 403, 302, 200]) {
    const { fetcher, calls } = stub(url => url === sources.bynaraModels.url ? Response.json({ data: [{ id: "a" }] })
      : new Response("private login", { status, headers: { "content-type": status === 200 ? "text/html" : "text/plain", location: "https://other.test" } }))
    const res = await account(request("bynara"), config, fetcher)
    const text = await res.text()
    expect(text).not.toContain("private login")
    expect(JSON.parse(text)).toMatchObject({ account: { accessibleModels: ["a"] }, partial: true,
      sectionErrors: Array.from({ length: 3 }, () => ({ code: "session_rejected" })) })
    expect(calls.sort()).toEqual([sources.bynaraModels.url, sources.bynaraSession.url].sort())
  }
})

test("organization management access requires the exact binding and never takes the inference key", async () => {
  const { fetcher, calls } = stub((url, headers) => {
    expect(headers.get("authorization")).toBe("Bearer " + management)
    expect(headers.has("cookie")).toBe(false)
    expect(url).toBe(sources.openrouterCredits.url)
    return Response.json({ data: { total_credits: 100.5, total_usage: 25.75 } })
  })
  for (const field of [...Object.keys(base), "X-Key-Digest", "authorization"]) {
    expect((await account(request("openrouter", { [field]: "other" }), config, fetcher)).status).toBe(403)
  }
  expect((await account(request("bynara", { authorization: "Bearer changed" }), config, fetcher)).status).toBe(403)
  expect(calls).toHaveLength(0)
  const result = await account(request("openrouter"), config, fetcher)
  expect(await result.json()).toMatchObject({ account: { available: 74.75, charge: 25.75, usageScope: "organization" },
    provenance: { balance: { access: "management", scope: "organization" } } })
  expect(calls).toHaveLength(1)
})

test("no secrets, fingerprints or other workspace targets in capability discovery", async () => {
  const manifest = await capabilities(request("openrouter"), config).text()
  for (const secret of [management, cookie, digest, key]) expect(manifest).not.toContain(secret)
  expect(manifest).toContain("openrouter")
  expect(await capabilities(request("openrouter", { "X-Workspace-Id": "other" }), config).text()).not.toContain('"id":"openrouter"')
  expect(() => bindings({ ...env, BYNARA_TWO_BINDING: target, BYNARA_TWO_SESSION_COOKIE: cookie, BYNARA_TWO_SUBJECT: subject })).toThrow()
  expect(() => bindings({ BYNARA_ONE_BINDING: target })).toThrow()
  expect(() => bindings({ BYNARA_ONE_BINDING: target, BYNARA_ONE_SESSION_COOKIE: cookie })).toThrow()
  expect(() => bindings({ ...env, BYNARA_ONE_SESSION_COOKIE: "a=b\nX: a" })).toThrow()
})

test("a login-only shared catalog requires a dedicated publishing identity", () => {
  const source = { provider: "example", scope: "provider", access: "session" } as const
  expect(() => publisherCredential(source, { EXAMPLE_ONE_SESSION_COOKIE: "account" })).toThrow()
  expect(publisherCredential(source, { EXAMPLE_CATALOG_SESSION_COOKIE: "publisher" })).toEqual({ kind: "session", value: "publisher" })
  expect(() => publisherCredential(sources.bynaraBalance)).toThrow()
  expect(() => bindings({ BYNARA_CATALOG_BINDING: target, BYNARA_CATALOG_SESSION_COOKIE: cookie, BYNARA_CATALOG_SUBJECT: subject })).toThrow()
})

test("a missing or mismatched Bynara subject blocks private reads", async () => {
  for (const expected of [undefined, subject]) {
    const { calls, fetcher } = stub(url => url === sources.bynaraModels.url
      ? Response.json({ data: [{ id: "a" }] })
      : Response.json({ user: { id: "different-account" } }))
    const result = await bynaraAccount(key, cookie, fetcher, expected)
    expect(calls).toEqual(expected ? [sources.bynaraModels.url, sources.bynaraSession.url] : [sources.bynaraModels.url])
    expect(result.account).toEqual({ accessibleModels: ["a"] })
    expect(result.partial).toBe(true)
    expect(result.sectionErrors).toHaveLength(3)
    for (const error of result.sectionErrors) expect(error.code).toBe("session_rejected")
  }
})

test("Bynara offers preserve eligibility and uniform percentages when another section fails", async () => {
  const offer = {
    models: ["a"], ends_at: "2090-01-01T07:00:00+07:00",
    unmet: [], closed: "", claimed: false, percent: 20, percent_uniform: true,
  }
  const { fetcher } = stub(url => {
    if (url === sources.bynaraSession.url) return Response.json({ user: { id: subject } })
    if (url === sources.bynaraModels.url) return Response.json({ data: [{ id: "a" }] })
    if (url === sources.bynaraBalance.url) return Response.json({ balance: "12" })
    if (url === sources.bynaraQuota.url) return Response.json({})
    expect(url).toBe(sources.bynaraDiscounts.url)
    return Response.json({ data: [
      { ...offer, name: "Unmet", closed: "claim", unmet: ["requirement"] },
      { ...offer, name: "Closed", closed: "full", claimed: true },
      { ...offer, name: "Claim", closed: "claim" },
      { ...offer, name: "Joined", claimed: true, percent_uniform: false },
      { ...offer, name: "Automatic", percent: 12.5 },
      { ...offer, name: "Expired", ends_at: "2000-01-01T00:00:00Z" },
    ] })
  })
  const result = await bynaraAccount(key, cookie, fetcher, subject)
  const details = { models: ["a"], endsAt: "2090-01-01T00:00:00.000Z" }
  expect(JSON.parse(JSON.stringify(result.account.offers))).toEqual([
    { ...details, name: "Unmet", state: "unavailable", percent: 20 },
    { ...details, name: "Closed", state: "unavailable", percent: 20 },
    { ...details, name: "Claim", state: "claimable", percent: 20 },
    { ...details, name: "Joined", state: "joined" },
    { ...details, name: "Automatic", state: "automatic" },
  ])
  expect(result.sections).toMatchObject({ access: "success", balance: "success", quota: "unavailable", offers: "success" })
  expect(result.partial).toBe(true)
  expect(result.sectionErrors).toMatchObject([{ section: "quota", code: "malformed_response" }])
})

test("rejects conflicting adapters for the same local key", () => {
  expect(() => bindings({ ...env, ANTIGRAVITY_ONE_BINDING: target, ANTIGRAVITY_ONE_USAGE_SNAPSHOT: "{}" })).toThrow("Duplicate")
})

test("snapshot requires exact binding, rejects expired data and reports actual capture time", async () => {
  const capturedAt = new Date(Date.now() - 60000).toISOString()
  const snapshot = (time: string) => bindings({ ANTIGRAVITY_ONE_BINDING: target,
    ANTIGRAVITY_ONE_USAGE_SNAPSHOT: JSON.stringify({ capturedAt: time, windows: [{ label: "Gemini", percent: 10 }] }) })
  const { calls, fetcher } = stub(() => { throw new Error() })
  const read = (time: string, headers = {}) => account(request("antigravity", headers), snapshot(time), fetcher)
  expect((await read(capturedAt, { "X-Workspace-Id": "elsewhere" })).status).toBe(403)
  expect((await read(capturedAt, { authorization: "Bearer " + key })).status).toBe(403)
  expect(await (await read(capturedAt)).json()).toMatchObject({ provenance: { quota: { capturedAt, access: "snapshot", scope: "account" } } })
  expect(await (await read("2001-01-01T00:00:00.000Z")).text()).toContain("Refresh")
  expect(calls).toHaveLength(0)
})

test("LongCat requires data.userId before reading a pack and never sends an inference key", async () => {
  const config = bindings({ LONGCAT_ONE_BINDING: target, LONGCAT_ONE_SESSION_COOKIE: cookie, LONGCAT_ONE_SUBJECT: "123" })
  for (const userId of [456, 123]) {
    const { calls, fetcher } = stub((url, headers) => {
      expect(headers.has("authorization")).toBe(false)
      expect(headers.get("cookie")).toBe(cookie)
      if (url === sources.longcatSession.url) return Response.json({ code: 0, data: { userId, uid: 123 } })
      return Response.json({ code: 0, data: { otherLots: [], currentLot: null } })
    })
    const result = await account(request("longcat"), config, fetcher)
    expect(result.status).toBe(userId === 123 ? 200 : 502)
    expect(calls.length).toBe(userId === 123 ? 2 : 1)
    if (userId !== 123) expect(await result.text()).toContain("Update the session cookie")
  }
})

test("per-key lists retain exact IDs without importing upstream account fields", async () => {
  for (const [provider, source] of [["opendesign-models", "opendesignAccess"], ["longcat-models", "longcatAccess"], ["meta", "metaAccess"]] as const) {
    const { calls, fetcher } = stub((url, headers) => {
      expect(url).toBe(sources[source].url)
      expect(headers.get("authorization")).toBe("Bearer " + key)
      expect(headers.has("cookie")).toBe(false)
      return Response.json({ data: [{ id: "a:b", balance: "sensitive" }, { id: "a:b" }] })
    })
    const response = await account(request(provider, { authorization: "Bearer " + key }), [], fetcher)
    const body = await response.text()
    expect(JSON.parse(body)).toMatchObject({ account: { accessibleModels: ["a:b"] }, provenance: { access: { scope: "key" } } })
    expect(body).not.toContain("sensitive")
    expect(calls).toHaveLength(1)
  }
})

test("OpenDesign respects usage permissions and personal scope", async () => {
  const config = bindings({ OPENDESIGN_ONE_BINDING: target, OPENDESIGN_ONE_SESSION_COOKIE: cookie, OPENDESIGN_ONE_SUBJECT: "ws-id:member-id" })
  for (const canViewUsage of [true, false]) {
    const { calls, fetcher } = stub(() => Response.json({ workspaceId: "ws-id", workspaceMemberId: "member-id",
      workspaceType: "personal", permissions: { canViewUsage }, billingMode: "shared", wallet: { balanceUsd: "3" }, designPlanWindows: [] }))
    const result = await account(request("opendesign"), config, fetcher)
    expect(calls).toHaveLength(canViewUsage ? 2 : 1)
    if (canViewUsage) expect(await result.json()).toMatchObject({ provenance: { balance: { scope: "account" } } })
    else expect(result.status).toBe(502)
  }
})

test("Token Harbor wallet and allowance remain isolated on session expiry or partial key failures", async () => {
  const subject = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  const config = bindings({ TOKENHARBOR_TEAM_BINDING: target, TOKENHARBOR_TEAM_SESSION_COOKIE: cookie, TOKENHARBOR_TEAM_SUBJECT: subject })
  for (const expired of [false, true]) {
    const { calls, fetcher } = stub((url, headers) => {
      const session = url === sources.tokenharborBilling.url || url === sources.tokenharborWallet.url
      expect(headers.get("cookie")).toBe(session ? cookie : null)
      expect(headers.get("authorization")).toBe(session ? null : "Bearer " + key)
      if (url === sources.tokenharborBilling.url) {
        const row = "a:" + JSON.stringify({ userId: subject, initialBalance: 100 }) + "\n"
        return expired ? new Response(null, { status: 401 }) : new Response("<script>self.__next_f.push(" + JSON.stringify([1, row]) + ")</script>")
      }
      if (url === sources.tokenharborWallet.url) return Response.json({ wallet: {
        balance_paid: 10, balance_bonus: 2, balance_trial: 1.5, balance_bonus_locked: 200,
      } })
      if (url === sources.tokenharborAccess.url) return Response.json({ data: [{ id: "one" }] })
      return new Response(null, { status: 503 })
    })
    const response = await account(request("tokenharbor", { authorization: "Bearer " + key }), config, fetcher)
    const body = await response.json() as import("./types").AccountResponse
    expect(body.partial).toBe(true)
    expect(body.account.accessibleModels).toEqual(["one"])
    if (!expired) {
      expect(body.account.available).toBe(13.5)
      expect(body.provenance.balance?.access).toBe("session")
    } else {
      expect(calls).not.toContain(sources.tokenharborWallet.url)
      expect(body.sectionErrors.some(e => e.code === "session_rejected")).toBe(true)
    }
  }
})

test("OpenRouter key usage and free limits never imply organization credit or reveal owner details", async () => {
  const { fetcher, calls } = stub((url, headers) => {
    expect(headers.get("authorization")).toBe("Bearer " + key)
    return url === sources.openrouterKey.url ? Response.json({ data: {
      usage: 25.5, limit: 100, limit_remaining: 74.5, limit_reset: "monthly", creator_user_id: "private-owner",
      free_model_daily_requests: { limit: 50, remaining: 38, used: 12 }, label: key,
    } }) : Response.json({ data: [{ id: "vendor/chat" }] })
  })
  const response = await account(request("openrouter-key", { authorization: "Bearer " + key }), [], fetcher)
  const body = await response.json() as import("./types").AccountResponse
  expect(calls.sort()).toEqual([sources.openrouterKey.url, sources.openrouterAccess.url].sort())
  expect(body.account.charge).toBe(25.5)
  expect(body.account.available).toBeUndefined()
  expect(body.account.windows).toMatchObject([{ limit: 100, remaining: 74.5 }, { used: 12, remaining: 38 }])
  expect(body.provenance.usage?.scope).toBe("key")
  expect(JSON.stringify(body)).not.toContain("private-owner")
})

test("Bynara accepts exact integer account IDs and rejects lossy numeric IDs", async () => {
  for (const [id, expected] of [[45, true], [Number.MAX_SAFE_INTEGER + 1, false], [null, false]] as const) {
    const { calls, fetcher } = stub(url => {
      if (url === sources.bynaraSession.url) return Response.json({ user: { id } })
      if (url === sources.bynaraBalance.url) return Response.json({ available: "5" })
      if (url === sources.bynaraQuota.url) return Response.json({ rpm_limit: 1 })
      return Response.json({ data: [] })
    })
    const result = await bynaraAccount(key, cookie, fetcher, String(id))
    expect(calls.includes(sources.bynaraBalance.url)).toBe(expected)
    expect(result.partial).toBe(!expected)
  }
})
