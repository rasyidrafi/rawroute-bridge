import type { ProviderAccountQuotaWindow, ProviderAccountResult } from "./types"

const maxAgeMs = 60 * 60 * 1000
const invalidUsage = "Invalid Antigravity usage output."
const families = ["Gemini", "Claude", "GPT-OSS", "Quota"] as const
const windowLabels = new Map([
  ["weekly", "weekly"], ["7d", "weekly"], ["5h", "5 hours"], ["daily", "daily"], ["24h", "daily"],
])
const labels = new Set(families.flatMap((family) => [
  family,
  ...Array.from(windowLabels.values(), (window) => `${family} (${window})`),
]))

function record(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>
}

function parseJSON(input: string): unknown {
  try {
    return JSON.parse(input)
  } catch {
    return undefined
  }
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === "number" && value >= 0 && value <= max
}

function isoTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return
  const day = value.slice(0, 10)
  const midnight = new Date(`${day}T00:00:00.000Z`)
  const date = new Date(value)
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day ||
      !Number.isFinite(date.getTime())) return
  const iso = date.toISOString()
  if (iso.length === 24) return iso
}

function quotaLabel(group: string, id: string, window: string): string {
  // Use fixed display text so group names, bucket IDs and window strings cannot leak account data.
  const family = families.find((candidate) => {
    const name = candidate.toLowerCase()
    return group === name || group === `${name} models` ||
      [name, `${name}-weekly`, `${name}-5h`, `${name}-daily`].includes(id)
  }) ?? "Quota"
  const period = windowLabels.get(window)
  return period ? `${family} (${period})` : family
}

export function createUsageSnapshot(cliOutput: string, now = Date.now()): string {
  const usage = record(parseJSON(cliOutput))
  const command = record(usage?.command)
  const groups = record(command?.data)?.groups
  if (typeof usage?.status !== "string" || usage.status.toUpperCase() !== "SUCCESS" ||
      command?.name !== "usage" || !Array.isArray(groups)) throw new Error(invalidUsage)

  const windows: ProviderAccountQuotaWindow[] = []
  for (const item of groups) {
    const group = record(item)
    if (!group || (group.name !== undefined && typeof group.name !== "string") ||
        (group.buckets !== undefined && !Array.isArray(group.buckets))) throw new Error(invalidUsage)
    for (const entry of group.buckets ?? []) {
      const bucket = record(entry)
      if (!bucket || typeof bucket.id !== "string" || !bucket.id.trim() ||
          (bucket.window !== undefined && typeof bucket.window !== "string") ||
          (bucket.remaining_fraction !== undefined && !inRange(bucket.remaining_fraction, 1)))
        throw new Error(invalidUsage)

      const label = quotaLabel(group.name?.trim().toLowerCase() ?? "", bucket.id.trim().toLowerCase(),
        bucket.window?.trim().toLowerCase() ?? "")
      const remaining = bucket.remaining_fraction
      const resets = isoTimestamp(bucket.reset_time)
      windows.push({
        label,
        ...(remaining !== undefined ? { percent: (1 - remaining) * 100 } : {}),
        ...(resets ? { resets } : {}),
      })
    }
  }

  const capturedAt = new Date(now)
  if (!windows.length || !Number.isFinite(capturedAt.getTime())) throw new Error(invalidUsage)
  const timestamp = capturedAt.toISOString()
  if (isoTimestamp(timestamp) !== timestamp) throw new Error(invalidUsage)
  return JSON.stringify({ capturedAt: timestamp, windows })
}

function isQuotaWindow(value: unknown): value is ProviderAccountQuotaWindow {
  const window = record(value)
  return !!window && Object.keys(window).every((key) => ["label", "percent", "resets"].includes(key)) &&
    typeof window.label === "string" && labels.has(window.label) &&
    (window.percent === undefined || inRange(window.percent, 100)) &&
    (window.resets === undefined || isoTimestamp(window.resets) === window.resets)
}

export async function antigravityAccount(snapshot: string): Promise<ProviderAccountResult> {
  const data = record(parseJSON(snapshot))
  const capturedAt = isoTimestamp(data?.capturedAt)
  const age = Date.now() - Date.parse(capturedAt ?? "")
  const windows = data?.windows
  if (!data || Object.keys(data).length !== 2 || !capturedAt || capturedAt !== data.capturedAt ||
      age < 0 || age > maxAgeMs || !Array.isArray(windows) || !windows.length || !windows.every(isQuotaWindow)) {
    return {
      account: {},
      sections: { balance: "unavailable", quota: "unavailable", usage: "unavailable" },
      sectionErrors: [{
        section: "quota",
        status: 0,
        code: "malformed_response",
        message: "Antigravity quota snapshot is missing, invalid, or outside its freshness window.",
      }],
      partial: true,
    }
  }

  const result = {
    account: { windows },
    sections: { balance: "unavailable", quota: "success", usage: "unavailable" },
    sectionErrors: [],
    partial: false,
    sourceCapturedAt: capturedAt,
  } satisfies ProviderAccountResult & { sourceCapturedAt: string }
  return result
}

if (import.meta.main) {
  try {
    console.log(createUsageSnapshot(await Bun.stdin.text()))
  } catch {
    console.error(invalidUsage)
    process.exitCode = 1
  }
}
