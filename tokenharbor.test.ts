import { expect, test } from "bun:test"
import { convertTokenHarbor } from "./tokenharbor"

type Row = Record<string, unknown>
const now = Date.parse("2026-12-12T12:00:00Z")
const freeUntil = "2026-12-16T07:59:00+00:00"
const ends_at = "2026-12-16T07:59:00.000Z"
const free = { priceIn: 0, priceOut: 0, isFree: true }
const render = (rows: Row[], freeRows: Row[] = [], otherRows: Row[] = []) => {
  const data = '2:' + JSON.stringify(["$", "$L4", null, { rows, freeRows, otherRows }]) + '\n'
  const packet = (chunk: string) => '<script nonce="test">self.__next_f.push(' + JSON.stringify([1, chunk]) + ');</script>'
  return '<script>throw new Error("never executed")</script>' + packet(data.slice(0, 37)) + packet(data.slice(37))
}

test("reads split Flight records, exact IDs, and modality references", () => {
  const html = render([{ surface: "muse", ...free, inputModalities: ["text", "pdf", "file"] }], [
    { surface: "muse:free", ...free, freeUntil, outputModalities: ["text"] },
    { surface: "muse", ...free, freeUntil, outputModalities: "$2:props:freeRows:0:outputModalities" },
  ])
  const provider = convertTokenHarbor(html, now)
  expect(provider.id).toBe("tokenharbor")
  expect(Object.keys(provider.models)).toEqual(["muse", "muse:free"])
  expect(provider.models.muse).toMatchObject({
    modalities: { input: ["text", "application/pdf"], output: ["text"] },
    cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    x_offer: { kind: "free", ends_at },
  })
  expect(provider.models["muse:free"]).toMatchObject({ x_offer: { kind: "free", ends_at } })
  for (const model of Object.values(convertTokenHarbor(html, Date.parse(ends_at)).models)) {
    expect(model).not.toHaveProperty("cost")
    expect(model).not.toHaveProperty("x_offer")
  }
})

test("restores verified list rates for the exact regular ID at expiry", () => {
  const html = render([], ["muse", "muse:free"].map(surface => ({
    surface, ...free, freeUntil, listIn: 0.5, listOut: 2.5,
  })))
  const active = convertTokenHarbor(html, now).models
  expect(active.muse).toMatchObject({
    x_promotion: { ends_at, list: { input: 0.5, output: 2.5 }, discount_percent: { input: 100, output: 100 } },
  })
  expect(active["muse:free"]).toMatchObject({ x_offer: { kind: "free", ends_at } })
  expect((active["muse:free"] as Row).x_promotion).toBeUndefined()
  const expired = convertTokenHarbor(html, Date.parse(ends_at)).models
  expect(expired.muse).toMatchObject({ cost: { text: { input: { price: 0.5 }, output: { price: 2.5 } } } })
  expect(expired["muse:free"]).not.toHaveProperty("cost")
})

test("projects standard USD rates and distinct inclusive and exclusive context tiers", () => {
  const inputRule = "Applies when one request's input (new, cache-hit and cache-write tokens together)"
  const html = render([{
    surface: "standard", priceIn: 2, priceOut: 10, listIn: 4, listOut: 20, cache: { read: 0.1, write: 2.5 },
    longContext: { label: "272K+ tokens", rule: inputRule + " is 272K tokens or more;", priceIn: 4, priceOut: 15, cacheRead: 0.2, cacheWrite: 5 },
    speedBuilds: [{
      surface: "speed", priceIn: 5, priceOut: 25,
      longContext: { label: "Over 100K tokens", rule: inputRule + " is over 100K tokens;", priceIn: 10, priceOut: 50 },
    }],
  }])
  const { models } = convertTokenHarbor(html, now)
  expect(models.standard).toMatchObject({ cost: { text: {
    input: { price: 2, cache: { read: 0.1, write: 2.5 }, overrides: [
      { when: { context: { gte: 272_000 } }, price: 4, cache: { read: 0.2, write: 5 } },
    ] },
    output: { price: 10, overrides: [{ when: { context: { gte: 272_000 } }, price: 15 }] },
  } } })
  expect((models.standard as Row).x_promotion).toBeUndefined()
  expect(models.speed).toMatchObject({ cost: { text: {
    input: { price: 5, overrides: [{ when: { context: { gt: 100_000 } }, price: 10 }] },
    output: { price: 25, overrides: [{ when: { context: { gt: 100_000 } }, price: 50 }] },
  } } })
  expect(models.speed).toMatchObject({ cost: { text: { input: { cache: undefined } } } })
})

test("omits incomplete prices and rejects missing or ambiguous catalogs", () => {
  const { models } = convertTokenHarbor(render([
    { surface: "partial", priceIn: 1, priceOut: null },
    { surface: "invalid-tier", priceIn: 1, priceOut: 2, longContext: { label: "unknown" } },
  ]), now)
  expect(models.partial).not.toHaveProperty("cost")
  expect(models["invalid-tier"]).not.toHaveProperty("cost")
  expect(() => convertTokenHarbor(render([]))).toThrow("Empty TokenHarbor catalog")
  expect(() => convertTokenHarbor("<script>let unsupported = 1</script>")).toThrow("Expected one")
  expect(() => convertTokenHarbor(render([{ surface: "conflict", priceIn: 1 }], [{ surface: "conflict", ...free }]))).toThrow("Ambiguous")
})
