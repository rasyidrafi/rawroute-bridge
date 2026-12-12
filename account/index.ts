import { addSummary, readSummary, summaryMessage } from "./summary"
import { harborWallet } from "./harbor-wallet"
import { antigravityAccount } from "./antigravity"
import { boundLongcatAccount } from "./longcat"
import { museCodeAccount } from "./muse-code"
import { openDesignAccount } from "./opendesign"
import { SessionRejected } from "./session"
import { withAccess } from "./access"
import { sources, type SourceId } from "../sources"
import { selectBinding, type Binding } from "./bindings"
import { fetchKenariAccount, KenariError, KenariKeyNotAllowedError } from "./kenari"
import { fetchTokenHarborAccount, TokenHarborError } from "./tokenharbor"
import { bynaraAccount, openrouterAccount, openrouterKeyAccount, sessionMessage } from "./private"
import type { AccountResponse, ProviderAccountResult, ProviderAccountSection } from "./types"

const openai = ["openai-chat", "openai-responses"]
const sessionAccount = { access: "session", scope: "account" } as const
const sessionOrganization = { access: "session", scope: "organization" } as const
const snapshot = { access: "snapshot", scope: "account" } as const
type Mapping = Partial<Record<ProviderAccountSection, SourceId | typeof sessionAccount | typeof sessionOrganization | typeof snapshot>>
const bearer = (path: string) => ({ path, protocols: openai, auth: ["bearer"] })
const anthropic = (path: string) => ({ path, protocols: ["anthropic-messages"], auth: ["bearer", "x-api-key"] })
type Adapter = {
  catalogId?: string
  id: string
  name: string
  hostname: string
  sections: Mapping
  rules: { path: string; protocols: string[]; auth: string[] }[]
} & (
  | { credential: "inference"; read: (key: string, optionalCredential: string | undefined, fetcher: typeof fetch, subject?: string) => Promise<ProviderAccountResult> }
  | { credential: "bridge"; read: (credential: string, fetcher: typeof fetch, subject?: string) => Promise<ProviderAccountResult> }
)

async function harborAccount(key: string, cookie: string | undefined, fetcher: typeof fetch, subject?: string) {
  const selected = withAccess("tokenharborAccess", key, fetcher, fetchTokenHarborAccount(key, fetcher))
  if (!cookie) return selected
  const [usage, wallet] = await Promise.allSettled([selected, harborWallet(cookie, fetcher, subject)])
  const result: ProviderAccountResult = usage.status === "fulfilled" ? usage.value : {
    account: {}, sections: { balance: "unavailable", quota: "unavailable", usage: "unavailable", access: "unavailable" },
    sectionErrors: [
      { section: "quota", status: 502, message: "Unable to read quota." },
      { section: "access", status: 502, message: "Unable to read models for this key." },
    ], partial: true,
  }
  if (wallet.status === "fulfilled") {
    Object.assign(result.account, wallet.value)
    result.sections.balance = "success"
  } else {
    const rejected = wallet.reason instanceof SessionRejected
    result.sectionErrors.push({ section: "balance", status: rejected ? 401 : 502,
      code: rejected ? "session_rejected" : "internal_error", message: rejected ? sessionMessage : "Unable to read wallet." })
    result.partial = true
  }
  return result
}

const adapters: Adapter[] = [
  { id: "kenari", name: "Kenari", hostname: "kenari.id", credential: "inference", read: fetchKenariAccount,
    sections: { balance: "kenariBalance", quota: "kenariQuota", usage: "kenariUsage" },
    rules: [bearer("/v1"), anthropic("/")] },
  { id: "tokenharbor", name: "Token Harbor", hostname: "tokenharbor.ai", credential: "inference", read: harborAccount,
    sections: { balance: "tokenharborWallet", quota: "tokenharborQuota", access: "tokenharborAccess" },
    rules: [
      { path: "/v1", protocols: openai, auth: ["bearer"] },
      { path: "/", protocols: ["anthropic-messages"], auth: ["bearer", "x-api-key"] },
    ] },
  { id: "bynara", name: "NaraRouter", hostname: "router.bynara.id", credential: "inference", read: bynaraAccount,
    sections: { access: "bynaraModels", balance: "bynaraBalance", quota: "bynaraQuota", offers: "bynaraDiscounts" },
    rules: [{ path: "/v1", protocols: openai, auth: ["bearer"] }] },
  // A bound dashboard takes precedence for its exact target. It never needs
  // the inference key, even when the same service supports key discovery.
  { id: "longcat", name: "LongCat", hostname: "api.longcat.chat", credential: "bridge", read: boundLongcatAccount,
    sections: { quota: sessionAccount }, rules: [bearer("/openai/v1"), bearer("/openai"), anthropic("/anthropic")] },
  { id: "opendesign", name: "OpenDesign", hostname: "amr-link.open-design.ai", credential: "bridge", read: openDesignAccount,
    sections: { balance: sessionOrganization, quota: sessionOrganization }, rules: [bearer("/v1"), anthropic("/")] },
  { id: "muse-code", catalogId: "meta", name: "Muse Code", hostname: "api.meta.ai", credential: "bridge", read: async (cookie, fetcher, subject) => {
      const result = await museCodeAccount(cookie, fetcher, subject)
      result.account.note = "Muse Code team subscription. Separate Model API keys use pay-as-you-go billing."
      return result
    },
    sections: { quota: sessionOrganization }, rules: [bearer("/v1"), anthropic("/")] },
  { id: "antigravity", name: "Antigravity", hostname: "", credential: "bridge", read: antigravityAccount,
    sections: { quota: snapshot }, rules: [] },
  { id: "longcat-models", catalogId: "longcat", name: "LongCat", hostname: "api.longcat.chat", credential: "inference",
    read: (key, _, fetcher) => withAccess("longcatAccess", key, fetcher),
    sections: { access: "longcatAccess" }, rules: [bearer("/openai/v1"), bearer("/openai")] },
  { id: "longcat-ai-models", catalogId: "longcat", name: "LongCat", hostname: "api.longcat.ai", credential: "inference",
    read: (key, _, fetcher) => withAccess("longcatAiAccess", key, fetcher),
    sections: { access: "longcatAiAccess" }, rules: [bearer("/openai/v1"), bearer("/openai")] },
  { id: "opendesign-models", catalogId: "opendesign", name: "OpenDesign", hostname: "amr-link.open-design.ai", credential: "inference",
    read: (key, _, fetcher) => withAccess("opendesignAccess", key, fetcher),
    sections: { access: "opendesignAccess" }, rules: [bearer("/v1")] },
  { id: "meta", name: "Meta", hostname: "api.meta.ai", credential: "inference",
    read: (key, _, fetcher) => withAccess("metaAccess", key, fetcher),
    sections: { access: "metaAccess" }, rules: [bearer("/v1")] },
  { id: "openrouter", name: "OpenRouter", hostname: "openrouter.ai", credential: "bridge", read: openrouterAccount,
    sections: { balance: "openrouterCredits", usage: "openrouterCredits" },
    rules: [bearer("/api/v1")] },
  { id: "openrouter-key", catalogId: "openrouter", name: "OpenRouter", hostname: "openrouter.ai", credential: "inference",
    read: (key, _, fetcher) => withAccess("openrouterAccess", key, fetcher, openrouterKeyAccount(key, fetcher)),
    sections: { quota: "openrouterKey", usage: "openrouterKey", access: "openrouterAccess" }, rules: [bearer("/api/v1")] },
]

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

export function capabilities(request: Request, config: Binding[]) {
  const workspace = request.headers.get("X-Workspace-Id")
  const manifest = []
  for (const { id, catalogId, name, hostname, rules, credential } of adapters) {
    const targets = credential === "inference" ? undefined : config.filter(b => !b.summary && b.workspace === workspace && b.provider === id)
      .map(b => ({ providerId: b.instance, apiKeyId: b.key }))
    if (targets && !targets.length) continue
    manifest.push({ id, catalogId, name, hostname, rules, credential, targets })
  }
  return reply(manifest)
}

function provenance(result: ProviderAccountResult, mapping: Mapping): AccountResponse["provenance"] {
  const capturedAt = result.sourceCapturedAt ?? new Date().toISOString()
  return Object.fromEntries(Object.entries(mapping).flatMap(([section, source]) => {
    if (result.sections[section as ProviderAccountSection] !== "success") return []
    const { access, scope } = typeof source === "string" ? sources[source] : source
    return [[section, { access, scope: result.sourceScope ?? scope, capturedAt }]]
  }))
}

export async function account(request: Request, config: Binding[], fetcher = fetch) {
  const adapter = adapters.find(entry => entry.id === request.headers.get("X-Account-Provider"))
  if (!adapter) return reply({}, 400)
  const { headers } = request
  const bound = selectBinding(config, adapter.id, headers)
  const summary = selectBinding(config, adapter.catalogId ?? adapter.id, headers)
  const binding = summary?.summary ? summary : bound
  const key = headers.get("Authorization")?.match(/^Bearer (\S+)$/)?.[1]
  const digest = key ? Bun.SHA256.hash(key, "hex") : headers.get("X-Key-Digest")
  if (binding && binding.digest !== digest)
    return reply({ message: "The selected key changed. Update the bridge account binding." }, 403)
  try {
    let result: ProviderAccountResult
    if (adapter.credential === "bridge") {
      if (!binding || binding.summary || headers.has("Authorization")) return reply({}, 403)
      result = await adapter.read(binding.value, fetcher, binding.subject)
    } else {
      if (!key) return reply({}, 400)
      try {
        result = await adapter.read(key, binding?.summary ? undefined : binding?.value, fetcher, binding?.subject)
      } catch (error) {
        if (!binding?.summary || !(error instanceof TokenHarborError)) throw error
        result = {
          account: {}, partial: true,
          sections: { balance: "unavailable", quota: "unavailable", usage: "unavailable", access: "unavailable" },
          sectionErrors: [{ section: "quota", status: 502, message: "Unable to read quota." },
            { section: "access", status: 502, message: "Unable to read models for this key." }],
        }
      }
    }
    const response: AccountResponse = { ...result, provenance: provenance(result, adapter.sections) }
    if (binding?.summary) {
      addSummary(response, binding.provider, await readSummary(binding.provider).catch(() => undefined))
      result = response
    }
    if (!Object.values(result.sections).includes("success")) {
      const expired = result.sectionErrors.some(error => error.code === "session_rejected")
      return reply({ message: binding?.summary ? summaryMessage : expired ? sessionMessage : adapter.id === "antigravity"
        ? "Refresh the Antigravity usage snapshot and recreate the bridge." : "No account data available. Check the selected key and try again." }, 502)
    }
    const body = JSON.stringify(result)
    const secrets = [key, binding?.value]
    if (binding && binding.provider !== "openrouter" && binding.provider !== "antigravity") {
      for (const part of binding.value.split(";")) secrets.push(part.slice(part.indexOf("=") + 1).trim())
    }
    if (secrets.some(s => s && s.length >= 6 && body.includes(s))) return reply({}, 502)
    const { account, sections, sectionErrors, partial } = result
    return reply({ account, sections, sectionErrors, partial, provenance: response.provenance })
  } catch (error) {
    const message = error instanceof SessionRejected ? sessionMessage : error instanceof KenariKeyNotAllowedError
      ? "This key cannot read account data. An unrestricted key from the account is required."
      : error instanceof KenariError || error instanceof TokenHarborError
        ? error.message : adapter.id === "openrouter"
          ? "Unable to read organization credits. Check the bridge management key and permissions."
          : "Unable to read account data from the provider."
    return reply({ message }, 502)
  }
}
