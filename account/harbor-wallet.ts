import { requestSource } from "../sources"
import { SessionRejected } from "./session"

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

function parseModel(json: string): unknown {
  const model: unknown = JSON.parse(json)
  // JSON.parse keeps only the last occurrence of a key. Reject duplicates before trusting identity.
  const keys: Set<string>[] = []
  for (const [, token, property] of json.matchAll(/("(?:[^"\\]|\\.)*"|[{}])(\s*:)?/gs)) {
    if (token === "{") keys.push(new Set())
    else if (token === "}") keys.pop()
    else if (property) {
      const key: string = JSON.parse(token!)
      const current = keys.at(-1)!
      if (current.has(key)) throw new Error("Duplicate Flight model field")
      current.add(key)
    }
  }
  return model
}

async function matchesBillingIdentity(response: Response, subject: string): Promise<boolean> {
  const chunks: string[] = []
  let script = ""
  const html = new HTMLRewriter().on("script:not([src])", {
    text(part) {
      script += part.text
      if (!part.lastInTextNode) return
      const match = /^self\.__next_f\.push\((.*)\)\s*;?$/s.exec(script.trim())
      script = ""
      if (!match) return
      const entry: unknown = JSON.parse(match[1]!)
      if (Array.isArray(entry) && entry[0] === 3) throw new Error("Unexpected binary Flight entry")
      if (Array.isArray(entry) && entry[0] === 1 && typeof entry[1] === "string") chunks.push(entry[1])
    },
  })
  await html.transform(response).text()

  const identities = new Set<unknown>()
  const stream = Buffer.from(chunks.join(""))
  let offset = 0
  while (offset < stream.length) {
    const newline = stream.indexOf(10, offset)
    const end = newline === -1 ? stream.length : newline
    const line = stream.toString("utf8", offset, end)
    const lengthRow = /^[0-9a-f]+:[TAOoUSsLlGgMmV](?:([0-9a-f]+),)?/.exec(line)
    if (lengthRow) {
      // Flight text and binary records are byte-counted and may contain newlines.
      if (!lengthRow[1]) throw new Error("Invalid Flight record length")
      offset += lengthRow[0].length + Number.parseInt(lengthRow[1], 16)
      if (offset > stream.length) throw new Error("Truncated Flight record")
      continue
    }
    offset = end + 1
    const row = /^[0-9a-f]+:(\s*[\[{].*)$/is.exec(line)
    if (!row) continue
    const pending = [parseModel(row[1]!)]
    while (pending.length) {
      const value = pending.pop()
      if (Array.isArray(value)) {
        for (const item of value) pending.push(item)
      } else if (record(value)) {
        if (Object.hasOwn(value, "initialBalance") && Object.hasOwn(value, "userId"))
          identities.add(typeof value.userId === "string" ? value.userId.toLowerCase() : null)
        for (const item of Object.values(value)) pending.push(item)
      }
    }
  }
  return identities.size === 1 && identities.has(subject.toLowerCase())
}

export async function harborWallet(cookie: string, fetcher: typeof fetch, subject?: string): Promise<{ currency: "USD"; available: number }> {
  if (subject?.length !== 36 || !uuid.test(subject)) throw new SessionRejected()
  const credential = { kind: "session", value: cookie } as const

  async function read(source: "tokenharborBilling" | "tokenharborWallet") {
    const response = await requestSource(source, credential, fetcher)
    if (response.redirected || response.type === "opaqueredirect" || response.status === 401 || response.status === 403 ||
        (response.status >= 300 && response.status < 400)) throw new SessionRejected()
    if (!response.ok) throw new Error("Token Harbor request failed")
    return response
  }

  try {
    const billing = await read("tokenharborBilling")
    if (!await matchesBillingIdentity(billing, subject)) throw new SessionRejected()

    const response = await read("tokenharborWallet")
    const body = await response.text()
    if (response.headers.get("content-type")?.toLowerCase().includes("text/html") || body.trimStart().startsWith("<"))
      throw new SessionRejected()
    const data: unknown = JSON.parse(body)
    const wallet = record(data) && data.wallet
    if (!record(wallet)) throw new Error("Invalid Token Harbor wallet")
    const { balance_paid: paid, balance_trial: trial, balance_bonus: bonus } = wallet
    if (typeof paid !== "number" || typeof trial !== "number" || typeof bonus !== "number")
      throw new Error("Invalid Token Harbor wallet")
    const available = paid + trial + bonus
    if (!Number.isFinite(available)) throw new Error("Invalid Token Harbor balance")
    return { currency: "USD", available }
  } catch (error) {
    if (error instanceof SessionRejected) throw new SessionRejected()
    throw new Error("Token Harbor wallet could not be read.")
  }
}
