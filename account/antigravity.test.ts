import { expect, test } from "bun:test"
import { antigravityAccount, createUsageSnapshot } from "./antigravity"

function usage(buckets: unknown[], name = "Gemini Models"): string {
  return JSON.stringify({
    status: "SUCCESS",
    email: "person@example.invalid",
    command: { name: "usage", data: { groups: [{ name, buckets }] } },
  })
}

test("projects only sanitized account quota and preserves its capture time", async () => {
  const now = Date.now()
  const snapshot = createUsageSnapshot(usage([
    { id: "gemini-weekly", name: "person@example.invalid", window: "weekly", remaining_fraction: 0.75,
      reset_time: "2028-02-29T01:00:00+01:00" },
    { id: "synthetic-private-id", window: "weekly\nsynthetic-private-window", remaining_fraction: 0 },
  ], "person@example.invalid"), now)
  expect(snapshot).not.toMatch(/person@|synthetic-private|remaining_fraction|\n/)
  expect(await antigravityAccount(snapshot)).toEqual({
    account: { windows: [
      { label: "Gemini (weekly)", percent: 25, resets: "2028-02-29T00:00:00.000Z" },
      { label: "Quota", percent: 100 },
    ] },
    sections: { balance: "unavailable", quota: "success", usage: "unavailable" },
    sectionErrors: [],
    partial: false,
    sourceCapturedAt: new Date(now).toISOString(),
  })
})

test("omits missing usage and invalid calendar resets", async () => {
  const snapshot = createUsageSnapshot(usage([
    { id: "gemini-weekly", window: "weekly", reset_time: "2026-02-30T00:00:00Z" },
    { id: "gemini-5h", window: "5h", remaining_fraction: 1 },
  ]))
  expect((await antigravityAccount(snapshot)).account.windows).toEqual([
    { label: "Gemini (weekly)" }, { label: "Gemini (5 hours)", percent: 0 },
  ])
})

test("rejects malformed CLI input with a fixed error", () => {
  for (const input of ["synthetic-private-input", "{}", usage([]), usage([{}]),
    usage([{ id: "gemini-weekly", remaining_fraction: 1.5 }])]) {
    expect(() => createUsageSnapshot(input)).toThrow("Invalid Antigravity usage output.")
  }
})

test("rejects expired, future, malformed and unsanitized snapshots", async () => {
  const output = usage([{ id: "gemini-weekly", window: "weekly" }])
  const now = Date.now()
  const current = JSON.parse(createUsageSnapshot(output, now))
  for (const snapshot of [
    "",
    output,
    createUsageSnapshot(output, now - 3_600_001),
    createUsageSnapshot(output, now + 60_000),
    JSON.stringify({ ...current, email: "person@example.invalid" }),
    JSON.stringify({ ...current, windows: [{ label: "person@example.invalid" }] }),
    JSON.stringify({ ...current, windows: [{ label: "Gemini", percent: -1 }] }),
    JSON.stringify({ ...current, windows: [{ label: "Gemini", resets: "2026-02-30T00:00:00.000Z" }] }),
  ]) {
    const result = await antigravityAccount(snapshot)
    expect(result.sections.quota).toBe("unavailable")
    expect(result.account).toEqual({})
    expect(result).not.toHaveProperty("sourceCapturedAt")
    expect(JSON.stringify(result)).not.toContain("person@example.invalid")
  }
})
