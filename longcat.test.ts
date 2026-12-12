import { expect, test } from "bun:test"
import { convertLongCat } from "./longcat"

const heading = '<h2>Pay-As-You-Go currently supports LongCat-2.5. <a>\u200B</a></h2>'
const usd = `<table><thead><tr><th>Item</th><th>Discounted Price $/1M Tokens (limited-time)</th></tr></thead>
<tbody><tr><td>Uncached Input</td><td>$0.30</td></tr><tr><td>Cached Input</td><td>$0.006</td></tr>
<tr><td>Output</td><td>$1.20</td></tr></tbody></table>`
const cny = usd.replace("$0.30", "¥2").replace("$0.006", "¥0.04").replace("$1.20", "¥8")

test("LongCat publishes the exact model and USD rates with a limited-time offer", () => {
  const provider = convertLongCat(heading + cny + usd)
  expect(provider.id).toBe("longcat")
  expect(Object.keys(provider.models)).toEqual(["LongCat-2.5"])
  const model = provider.models["LongCat-2.5"]
  expect(model).toMatchObject({
    cost: { text: { input: { price: 0.30, cache: { read: 0.006 } }, output: { price: 1.20 } } },
    x_offer: { kind: "discount" },
  })
  expect(model.x_promotion).toBeUndefined()
  expect(convertLongCat(heading + usd.replace("Discounted Price $/1M Tokens (limited-time)", "Price $/1M Tokens"))
    .models["LongCat-2.5"]).not.toHaveProperty("x_offer")
})

test("LongCat requires unambiguous USD rates in the exact model section", () => {
  for (const html of [heading + cny, heading + usd + usd, heading + "<script>" + usd + "</script>",
    heading.replace("2.5", "2.0") + usd, heading + usd.replace("1M Tokens", "1K Tokens")]) {
    expect(() => convertLongCat(html)).toThrow()
  }
})
