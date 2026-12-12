import { requestSource } from "../sources"
import type { ProviderAccountResult } from "./types"

export type AccessSource = "longcatAiAccess" | "longcatAccess" | "opendesignAccess" | "metaAccess" | "openrouterAccess" | "tokenharborAccess" | "bynaraModels"

// Key visibility is a private observation. Never ingest these rows into pricing.
export async function selectedModels(source: AccessSource, key: string, fetcher: typeof fetch) {
  const response = await requestSource(source, { kind: "inference", value: key }, fetcher)
  if (!response.ok) throw new Error("Model access rejected")
  const { data } = await response.json() as { data?: unknown }
  if (!Array.isArray(data)) throw new Error("Malformed model access")
  const ids = data.map(row => {
    const id = row?.id
    if (typeof id !== "string" || !id.trim() || id.includes(key)) throw new Error("Invalid model ID")
    return id
  })
  return [...new Set(ids)].sort()
}

export async function withAccess(source: AccessSource, key: string, fetcher: typeof fetch,
  allowance?: Promise<ProviderAccountResult>): Promise<ProviderAccountResult> {
  const [access, quota] = await Promise.allSettled([selectedModels(source, key, fetcher), allowance])
  if (access.status === "rejected" && quota.status === "rejected") throw quota.reason
  const result: ProviderAccountResult = (quota.status === "fulfilled" && quota.value) || {
    account: {}, sections: { balance: "unavailable", quota: "unavailable", usage: "unavailable" },
    sectionErrors: [], partial: false,
  }
  if (quota.status === "rejected")
    result.sectionErrors.push({ section: "quota", status: 502, message: "Unable to read quota." })
  if (access.status === "fulfilled") {
    result.account.accessibleModels = access.value
    result.sections.access = "success"
  } else {
    result.sections.access = "unavailable"
    result.sectionErrors.push({ section: "access", status: 502, message: "Unable to read models for this key." })
  }
  result.partial = result.sectionErrors.length > 0
  return result
}
