import { expect, test } from "bun:test"
import { longcatAccount } from "./longcat"

const cookie = "sid=synthetic-longcat"
const lot = {
  consumedToken: 16780903, totalToken: 50000000, remainingToken: 33219097,
  expireTime: "2026-12-13 13:18:18", remainSeconds: 776162, status: "ACTIVE",
}
const summary = (currentLot: unknown) => ({ code: 0, data: { currentLot, otherLots: [] } })
const jsonFetcher = (body: unknown) => (async () => Response.json(body)) as unknown as typeof fetch

test("LongCat reads the current token pack with its provider-local expiry text", async () => {
  const calls: [string, RequestInit | undefined][] = []
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push([String(url), init])
    return Response.json(summary(lot))
  }) as unknown as typeof fetch
  const result = await longcatAccount(cookie, fetcher)
  expect(calls).toHaveLength(1)
  expect(calls[0]?.[0]).toBe("https://longcat.ai/api/pay/quota/metering/token-packs/summary")
  expect(calls[0]?.[1]).toMatchObject({ method: "POST", body: "{}", redirect: "manual" })
  expect(new Headers(calls[0]?.[1]?.headers).get("cookie")).toBe(cookie)
  expect(result).toEqual({
    account: { windows: [{
      label: "Current token pack", unit: "tokens", used: 16780903, limit: 50000000,
      remaining: 33219097, percent: 34, expiresText: "2026-12-13 13:18:18",
    }] },
    sections: { balance: "unavailable", quota: "success", usage: "unavailable" },
    sectionErrors: [],
    partial: false,
  })
})

test("LongCat distinguishes a null current lot from a missing or malformed lot", async () => {
  expect((await longcatAccount(cookie, jsonFetcher(summary(null)))).account).toEqual({ windows: [] })
  for (const invalid of [undefined, { ...lot, consumedToken: null }, { ...lot, expireTime: "2026-02-30 10:00:00" }]) {
    const result = await longcatAccount(cookie, jsonFetcher(summary(invalid)))
    expect(result.account).toEqual({})
    expect(result.sections.quota).toBe("unavailable")
    expect(result.sectionErrors[0]?.code).toBe("malformed_response")
  }
})

test("LongCat reports session rejection without following a redirect or exposing its destination", async () => {
  let calls = 0
  const fetcher = (async () => {
    calls++
    return new Response(null, { status: 302, headers: { location: "/login?" + cookie } })
  }) as unknown as typeof fetch
  const result = await longcatAccount(cookie, fetcher)
  expect(calls).toBe(1)
  expect(result.sectionErrors[0]?.code).toBe("session_rejected")
  expect(JSON.stringify(result)).not.toContain(cookie)
})
