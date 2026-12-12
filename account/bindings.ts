import { summaryProviders } from "./summary"
// Only bridge-owned variables can supply sessions or management credentials.
const modes = {
  KENARI: { id: "kenari", suffix: "SESSION_COOKIE" },
  BYNARA: { id: "bynara", suffix: "SESSION_COOKIE", subject: /^[\w.-]+$/ },
  LONGCAT: { id: "longcat", suffix: "SESSION_COOKIE", subject: /^[1-9]\d*$/ },
  TOKENHARBOR: { id: "tokenharbor", suffix: "SESSION_COOKIE", subject: /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i },
  MUSE_CODE: { id: "muse-code", suffix: "SESSION_COOKIE", subject: /^\d+$/ },
  OPENDESIGN: { id: "opendesign", suffix: "SESSION_COOKIE", subject: /^[\w-]+:[\w-]+$/ },
  OPENROUTER: { id: "openrouter", suffix: "MANAGEMENT_KEY" },
  ANTIGRAVITY: { id: "antigravity", suffix: "USAGE_SNAPSHOT" },
} as const

export type Binding = {
  provider: (typeof modes)[keyof typeof modes]["id"]
  workspace: string
  instance: string
  key: string
  digest: string
  value: string
  subject?: string
  summary?: boolean
}

export function bindings(env: Record<string, string | undefined>): Binding[] {
  const result: Binding[] = []
  for (const [name, raw] of Object.entries(env)) {
    if (!raw || !name.endsWith("_BINDING")) continue
    const prefix = (Object.keys(modes) as (keyof typeof modes)[]).find(p => name.startsWith(p + "_"))
    if (!prefix) continue
    const label = name.slice(prefix.length + 1, -8)
    if (label === "CATALOG" || !/^[A-Z0-9_]+$/.test(label)) throw new Error("Invalid or reserved binding label in " + name)
    const mode = modes[prefix]
    const provider = mode.id
    const value = env[name.slice(0, -7) + mode.suffix]?.trim()
    const subject = env[name.slice(0, -7) + "SUBJECT"]?.trim()
    const parts = /^([\w.-]+)\/([\w.-]+)\/([\w.-]+)\/([a-f0-9]{64})$/.exec(raw)
    const summary = env[name.slice(0, -7) + "SUMMARY"] === "1"
    if (provider === "kenari" && !summary) throw new Error("Kenari only supports browser summaries")
    if (summary && (value || subject || !summaryProviders.includes(provider) ||
        result.some(b => b.summary && b.provider === provider)))
      throw new Error("Invalid or duplicate summary binding for " + name)
    if (!parts || (!summary && (!value || /[\r\n]/.test(value) ||
        ("subject" in mode && (!subject || !mode.subject.test(subject))) ||
        (mode.suffix === "SESSION_COOKIE" && !/^[^;=\s]+=[^;]+/.test(value)) ||
        (mode.suffix === "MANAGEMENT_KEY" && /\s/.test(value))))) {
      throw new Error("Invalid account binding or missing credential for " + name)
    }
    const workspace = parts[1]!, instance = parts[2]!, key = parts[3]!, digest = parts[4]!
    if (result.some(b => b.workspace === workspace && b.instance === instance && b.key === key))
      throw new Error("Duplicate account binding for " + name)
    result.push({ provider, workspace, instance, key, digest, value: value ?? "", subject, summary })
  }
  return result
}

export function selectBinding(config: Binding[], provider: string, headers: Headers) {
  return config.find(b => b.provider === provider && b.workspace === headers.get("X-Workspace-Id")
    && b.instance === headers.get("X-Provider-Id") && b.key === headers.get("X-Key-Id"))
}
