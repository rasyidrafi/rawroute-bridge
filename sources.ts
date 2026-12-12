// A credential determines how we read. Scope determines who may see the result.
// Only explicitly reviewed provider projections may enter the shared catalog.
export type Access = "public" | "inference" | "management" | "session"
export type Scope = "provider" | "organization" | "account" | "key"
type Source = { provider: string; url: `https://${string}`; access: Access; scope: Scope }

export const sources = {
  bynaraPricing: { provider: "bynara", url: "https://router.bynara.id/api/pricing", access: "public", scope: "provider" },
  bynaraImages: { provider: "bynara", url: "https://router.bynara.id/api/image-pricing", access: "public", scope: "provider" },
  bynaraModels: { provider: "bynara", url: "https://router.bynara.id/v1/models", access: "inference", scope: "key" },
  bynaraSession: { provider: "bynara", url: "https://router.bynara.id/api/auth/session", access: "session", scope: "account" },
  bynaraDiscounts: { provider: "bynara", url: "https://router.bynara.id/api/discounts", access: "session", scope: "account" },
  bynaraBalance: { provider: "bynara", url: "https://router.bynara.id/api/credits", access: "session", scope: "account" },
  bynaraQuota: { provider: "bynara", url: "https://router.bynara.id/api/usage/quota", access: "session", scope: "account" },
  kenariModels: { provider: "kenari", url: "https://kenari.id/v1/models", access: "public", scope: "provider" },
  kenariPricing: { provider: "kenari", url: "https://kenari.id/api/public/pricing", access: "public", scope: "provider" },
  kenariBalance: { provider: "kenari", url: "https://kenari.id/v1/account/balance", access: "inference", scope: "account" },
  kenariQuota: { provider: "kenari", url: "https://kenari.id/v1/account/quota", access: "inference", scope: "account" },
  kenariUsage: { provider: "kenari", url: "https://kenari.id/v1/usage?range=30d", access: "inference", scope: "key" },
  tokenrouterPricing: { provider: "tokenrouter", url: "https://tokenrouter-backend-api.tokenrouter.com/backend-api/api/pricing?sort_type=1", access: "public", scope: "provider" },
  tokenrouterPage: { provider: "tokenrouter", url: "https://www.tokenrouter.com/models/", access: "public", scope: "provider" },
  tokenharborModels: { provider: "tokenharbor", url: "https://tokenharbor.ai/models", access: "public", scope: "provider" },
  metaPricing: { provider: "meta", url: "https://dev.meta.ai/docs/pricing-rate-limits", access: "public", scope: "provider" },
  longcatPricing: { provider: "longcat", url: "https://longcat.ai/platform/docs/pricing/longcat-2.5", access: "public", scope: "provider" },
  tokenharborAccess: { provider: "tokenharbor", url: "https://tokenharbor.ai/v1/models", access: "inference", scope: "key" },
  longcatAiAccess: { provider: "longcat", url: "https://api.longcat.ai/openai/v1/models", access: "inference", scope: "key" },
  longcatAccess: { provider: "longcat", url: "https://api.longcat.chat/openai/v1/models", access: "inference", scope: "key" },
  opendesignAccess: { provider: "opendesign", url: "https://amr-link.open-design.ai/v1/models", access: "inference", scope: "key" },
  metaAccess: { provider: "meta", url: "https://api.meta.ai/v1/models", access: "inference", scope: "key" },
  tokenharborBilling: { provider: "tokenharbor", url: "https://tokenharbor.ai/dashboard/billing", access: "session", scope: "account" },
  tokenharborWallet: { provider: "tokenharbor", url: "https://tokenharbor.ai/api/wallet/live", access: "session", scope: "account" },
  longcatSession: { provider: "longcat", url: "https://longcat.ai/api/v1/user-current?includeAccountInfo=true", access: "session", scope: "account" },
  tokenharborQuota: { provider: "tokenharbor", url: "https://tokenharbor.ai/api/cli/free-tier", access: "inference", scope: "account" },
  opendesignPricing: { provider: "opendesign", url: "https://amr-api.open-design.ai/api/v1/public/model-prices", access: "public", scope: "provider" },
  nousModels: { provider: "nous", url: "https://inference-api.nousresearch.com/v1/models", access: "public", scope: "provider" },
  openrouterModels: { provider: "openrouter", url: "https://openrouter.ai/api/v1/models", access: "public", scope: "provider" },
  openrouterAccess: { provider: "openrouter", url: "https://openrouter.ai/api/v1/models/user", access: "inference", scope: "key" },
  openrouterKey: { provider: "openrouter", url: "https://openrouter.ai/api/v1/key", access: "inference", scope: "key" },
  openrouterCredits: { provider: "openrouter", url: "https://openrouter.ai/api/v1/credits", access: "management", scope: "organization" },
} as const satisfies Record<string, Source>

export type SourceId = keyof typeof sources
type Credential<A extends Access> = A extends "public" ? undefined : { kind: A; value: string }

export function requestSource<K extends SourceId>(id: K, credential: Credential<(typeof sources)[K]["access"]>, fetcher = fetch) {
  return send(sources[id], credential, fetcher)
}

function send({ url, access }: Source, credential: Credential<Access>, fetcher: typeof fetch) {
  const headers: Record<string, string> = { accept: url === sources.tokenharborBilling.url ? "text/html" : "application/json" }
  if (access === "public") {
    if (credential) throw new Error("Unexpected credential")
  } else {
    if (!credential || credential.kind !== access || !credential.value || /[\r\n]/.test(credential.value))
      throw new Error("Wrong credential for source")
    if (access === "session") headers.cookie = credential.value
    else headers.authorization = "Bearer " + credential.value
  }
  return fetcher(url, { headers, redirect: access === "session" ? "manual" : "error", cache: "no-store", signal: AbortSignal.timeout(access === "session" ? 3500 : 8000) })
}

export type ProviderSource = { [K in SourceId]: (typeof sources)[K]["scope"] extends "provider" ? K : never }[SourceId]

// Publication credentials are deliberately separate from private account bindings.
export function publisherCredential(source: Pick<Source, "provider" | "access" | "scope">, env = process.env) {
  if (source.scope !== "provider" || source.access === "inference") throw new Error("Private source rejected")
  if (source.access === "public") return undefined
  const prefix = source.provider.toUpperCase().replaceAll("-", "_")
  const suffix = source.access === "session" ? "SESSION_COOKIE" : "MANAGEMENT_KEY"
  const value = env[`${prefix}_CATALOG_${suffix}`]?.trim()
  if (!value) throw new Error("Missing publishing credential")
  return { kind: source.access, value }
}

export async function catalogJSON(id: ProviderSource) {
  const source = sources[id]
  const response = await send(source, publisherCredential(source), fetch)
  if (!response.ok) throw new Error("Catalog HTTP " + response.status)
  return response.json()
}
