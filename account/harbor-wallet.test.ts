import { expect, test } from "bun:test"
import { harborWallet } from "./harbor-wallet"
import { SessionRejected } from "./session"

const subject = "9adb3111-fcf1-4c8d-bca2-b522530e6081"
const other = "d3dd5137-7f17-4ab0-a9ce-dff87af3e56e"
const cookie = "test-session=fixture-only"
const billingUrl = "https://tokenharbor.ai/dashboard/billing"
const walletUrl = "https://tokenharbor.ai/api/wallet/live"
const props = { initialBalance: 100, userId: subject }
const flight = (...chunks: string[]) =>
  chunks.map(chunk => `<script>self.__next_f.push(${JSON.stringify([1, chunk])})</script>`).join("")
const billing = (value: unknown) => flight(`a:${JSON.stringify(["$", "component", null, value])}\n`)
const wallet = () => Response.json({ wallet: {
  balance_paid: 5.5,
  balance_trial: 2,
  balance_bonus: 1.25,
  balance_bonus_locked: 99,
}, extra: cookie })

function fixture(page: string | Response, live = wallet) {
  const calls: string[] = []
  const fetcher = (async (input: string | Request | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    expect(new Headers(init?.headers).get("cookie")).toBe(cookie)
    expect(init?.redirect).toBe("manual")
    if (url === billingUrl) return typeof page === "string" ? new Response(page) : page
    if (url === walletUrl) return live()
    throw new Error("Unexpected fixture request")
  }) as typeof fetch
  return { calls, fetcher }
}

test("binds fragmented Flight props before reading the live spendable balance", async () => {
  const row = `a:${JSON.stringify(["$", "component", null, props])}\n`
  const { calls, fetcher } = fixture(flight(row.slice(0, 30), row.slice(30)))
  expect(await harborWallet(cookie, fetcher, subject)).toEqual({ currency: "USD", available: 8.75 })
  expect(calls).toEqual([billingUrl, walletUrl])
})

test("rejects absent and invalid expected subjects before making a request", async () => {
  const { calls, fetcher } = fixture(billing(props))
  for (const value of [undefined, "invalid", subject + "\n"])
    await expect(harborWallet(cookie, fetcher, value)).rejects.toBeInstanceOf(SessionRejected)
  expect(calls).toEqual([])
})

test("rejects mismatched, split-object and conflicting dashboard identities", async () => {
  const embedded = `é\na:${JSON.stringify(props)}\n`
  for (const page of [
    flight(`b:T${Buffer.byteLength(embedded).toString(16)},${embedded}`),
    billing({ ...props, userId: other }),
    billing([{ initialBalance: 100 }, { userId: subject }]),
    billing([props, { ...props, userId: other }]),
    "<html><form>Sign in</form></html>",
    `<!--${billing(props)}-->`,
  ]) {
    const { calls, fetcher } = fixture(page)
    await expect(harborWallet(cookie, fetcher, subject)).rejects.toBeInstanceOf(SessionRejected)
    expect(calls).toEqual([billingUrl])
  }
})

test("rejects redirects, auth failures and wallet login HTML", async () => {
  for (const status of [302, 401, 403]) {
    const { calls, fetcher } = fixture(new Response(null, { status }))
    await expect(harborWallet(cookie, fetcher, subject)).rejects.toBeInstanceOf(SessionRejected)
    expect(calls).toEqual([billingUrl])
  }
  const { fetcher } = fixture(billing(props), () => new Response("<!doctype html><form>Sign in</form>"))
  await expect(harborWallet(cookie, fetcher, subject)).rejects.toBeInstanceOf(SessionRejected)
})

test("sanitizes malformed Flight rows and rejects duplicate identity keys", async () => {
  for (const page of [
    flight(`a:{"userId":"${cookie}"\n`),
    flight(`a:{"initialBalance":0,"userId":"${other}","userId":"${subject}"}\n`),
  ]) {
    const { calls, fetcher } = fixture(page)
    await expect(harborWallet(cookie, fetcher, subject)).rejects.toThrow("Token Harbor wallet could not be read.")
    expect(calls).toEqual([billingUrl])
  }
})

test("sanitizes transport errors and malformed or incomplete wallet balances", async () => {
  for (const live of [
    () => { throw new Error(cookie) },
    () => new Response(`{"wallet":"${cookie}"`),
    () => Response.json({ wallet: { balance_paid: 2, balance_trial: 0 } }),
    () => Response.json({ wallet: { balance_paid: "2", balance_trial: 0, balance_bonus: 0 } }),
    () => Response.json({ wallet: { balance_paid: 1e308, balance_trial: 1e308, balance_bonus: 0 } }),
  ]) {
    const { fetcher } = fixture(billing(props), live)
    try {
      await harborWallet(cookie, fetcher, subject)
      throw new Error("Expected a sanitized failure")
    } catch (error) {
      expect(String(error)).toBe("Error: Token Harbor wallet could not be read.")
    }
  }
})
