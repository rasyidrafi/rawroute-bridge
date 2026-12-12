import { expect, test } from "bun:test"
import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { bindings } from "./bindings"
import { account, capabilities } from "./index"
import { addSummary, parseSummary, readSummary } from "./summary"

const key = "synthetic-private-key"
const target = "workspace/provider/local/" + Bun.SHA256.hash(key, "hex")
const config = bindings({ LONGCAT_ONE_BINDING: target, LONGCAT_ONE_SUMMARY: "1" })
const now = Date.now()
const doc = {
  capturedAt: new Date(now - 5000).toISOString(), scope: "account", provider: "longcat",
  account: { windows: [{ label: "Current token pack", unit: "tokens", remaining: 0, limit: 20 }] },
}

test("one summary cannot be used for a second row or alongside a session", () => {
  expect(() => bindings({ LONGCAT_ONE_BINDING: target, LONGCAT_ONE_SUMMARY: "1",
    LONGCAT_TWO_BINDING: target.replace("local", "other"), LONGCAT_TWO_SUMMARY: "1" })).toThrow()
  expect(() => bindings({ LONGCAT_ONE_BINDING: target, LONGCAT_ONE_SUMMARY: "1", LONGCAT_ONE_SESSION_COOKIE: "session=a" })).toThrow()
  expect(() => bindings({ OPENROUTER_ONE_BINDING: target, OPENROUTER_ONE_SUMMARY: "1" })).toThrow()
})

test("summaries reject unexpected metadata, stale data, invalid scope and private display values", () => {
  expect(parseSummary(doc, "longcat").account.windows?.[0]?.remaining).toBe(0)
  for (const patch of [
    { capturedAt: new Date(now + 1).toISOString() }, { capturedAt: new Date(now - 3600000).toISOString() },
    { scope: "organization" }, { provider: "bynara" }, { cookie: "private" },
    { account: { plan: "private" } }, { account: { currency: "USD", balance: 10 } },
    { account: { windows: [{ label: "private", unit: "tokens", limit: 42 }] } },
  ]) expect(() => parseSummary({ ...doc, ...patch }, "longcat", now)).toThrow()
})

test("private summary preserves live key provenance and cannot follow symlinks or cross workspace", async () => {
  const old = process.env.BRIDGE_USAGE_DIR
  const dir = await mkdtemp(join(tmpdir(), "rr-usage-"))
  const path = join(dir, "longcat.json")
  process.env.BRIDGE_USAGE_DIR = dir
  const calls: string[] = []
  const fetcher = (async (url, init) => {
    calls.push(String(url))
    expect(new Headers(init?.headers).has("cookie")).toBe(false)
    return Response.json({ data: [{ id: "LongCat-2.5" }] })
  }) as typeof fetch
  const req = (workspace = "workspace", secret = key) => new Request("http://localhost/v1/account", {
    headers: { authorization: "Bearer " + secret, "X-Workspace-Id": workspace, "X-Provider-Id": "provider",
      "X-Key-Id": "local", "X-Account-Provider": "longcat-ai-models" },
  })
  try {
    await writeFile(path, JSON.stringify(doc), { mode: 0o600 })
    expect(await capabilities(req(), config).text()).not.toContain('"targets"')
    expect((await account(req("workspace", "changed"), config, fetcher)).status).toBe(403)
    expect(calls).toHaveLength(0)
    const result = await (await account(req(), config, fetcher)).json()
    expect(result).toMatchObject({ partial: false, account: { ...doc.account, accessibleModels: ["LongCat-2.5"] },
      provenance: { access: { access: "inference", scope: "key" }, quota: { access: "snapshot", capturedAt: doc.capturedAt } } })
    expect(calls).toEqual(["https://api.longcat.ai/openai/v1/models"])
    expect(await (await account(req("other"), config, fetcher)).text()).not.toContain("Current token pack")
    await rm(path)
    await symlink("other.json", path)
    await writeFile(join(dir, "other.json"), JSON.stringify(doc), { mode: 0o600 })
    await expect(readSummary("longcat", dir)).rejects.toThrow()
    expect(await (await account(req(), config, fetcher)).json()).toMatchObject({ partial: true,
      account: { accessibleModels: ["LongCat-2.5"] }, sectionErrors: [{ code: "summary_unavailable" }] })
  } finally {
    if (old === undefined) delete process.env.BRIDGE_USAGE_DIR
    else process.env.BRIDGE_USAGE_DIR = old
    await rm(dir, { recursive: true })
  }
})

test("Kenari snapshot adds a private daily allowance without replacing the live key quota", () => {
  const now = Date.parse("2026-12-12T23:50:00Z")
  const resets = "2026-12-13T00:00:00.000Z"
  const window = { label: "Daily tokens", unit: "tokens", used: 150, limit: 10_000_000, resets }
  const value = { provider: "kenari", scope: "account", capturedAt: new Date(now).toISOString(), account: { windows: [window] } }
  const summary = parseSummary(value, "kenari", now)
  const config = bindings({ KENARI_PRIMARY_BINDING: target, KENARI_PRIMARY_SUMMARY: "1" })
  expect(config[0]?.summary).toBe(true)
  const live = { account: { windows: [{ label: "Weekly", limit: 300 }] }, sections: {
    balance: "success", quota: "success", usage: "success" }, partial: false, sectionErrors: [],
    provenance: { quota: { scope: "account", access: "inference", capturedAt: value.capturedAt } },
  } satisfies import("./types").AccountResponse
  addSummary(live, "kenari", summary)
  expect(live).toMatchObject({ account: { windows: [{ label: "Weekly", limit: 300 }],
    offers: [{ daily: { limit: 10_000_000, remaining: 9_999_850, resets, staleAt: resets } }] },
    provenance: { quota: { access: "inference" }, offers: { access: "snapshot" } } })
  expect(() => parseSummary(value, "kenari", Date.parse(resets))).toThrow()
  expect(() => parseSummary({ ...value, account: { balance: 100 } }, "kenari", now)).toThrow()
  expect(() => parseSummary({ ...value, account: { windows: [{ ...window, used: 10_000_001 }] } }, "kenari", now)).toThrow()
})
