import { expect, test } from "bun:test"
import { convertMeta } from "./meta"

const notice = `<p>Muse Ember 1.1 (<code>muse-ember-1.1</code>) is free on Model API from December 8 until 11:59pm Pacific Time on December 15, 2026. After that, the rates below apply.</p>`
const rates = `<p>Muse Ember 1.1 (<code>muse-ember-1.1</code>) rates:</p>
<table><thead><tr><th>Usage</th><th>Standard mode (per 1M tokens)</th></tr></thead>
<tbody><tr><td>Cached input</td><td>$0.002</td></tr>
<tr><td>Input</td><td>$0.07</td></tr><tr><td>Output</td><td>$0.35</td></tr></tbody></table>`
const start = Date.parse("2026-12-08T08:00:00Z")
const end = Date.parse("2026-12-16T07:59:00Z")
const standard = { input: { price: 0.07, cache: { read: 0.002 } }, output: { price: 0.35 } }

test("Meta publishes the promotion only during the verified window", () => {
  for (const now of [start, end - 1]) {
    const provider = convertMeta(notice + rates, now)
    expect(provider.id).toBe("meta")
    expect(Object.keys(provider.models)).toEqual(["muse-ember-1.1"])
    expect(provider.models["muse-ember-1.1"]).toMatchObject({
      cost: { text: { input: { price: 0, cache: { read: 0 } }, output: { price: 0 } } },
      x_promotion: {
        ends_at: "2026-12-16T07:59:00.000Z",
        list: { input: 0.07, cache_read: 0.002, output: 0.35 },
        discount_percent: { input: 100, cache_read: 100, output: 100 },
      },
    })
  }
  for (const now of [start - 1, end]) {
    expect(convertMeta(notice + rates, now).models["muse-ember-1.1"]).toMatchObject({
      cost: { text: standard }, x_promotion: undefined,
    })
  }
})

test("Meta requires a matching visible notice and an unambiguous standard rate table", () => {
  for (const html of [rates, "<script>" + notice + "</script>" + rates,
    notice.replace("2026", "2027") + rates, notice.replace("muse-ember-1.1", "muse-ember-1.1-contributor") + rates]) {
    expect(convertMeta(html, start).models["muse-ember-1.1"]).toMatchObject({
      cost: { text: standard }, x_promotion: undefined,
    })
  }
  for (const html of [notice, notice + rates + rates, notice + rates.replace("1M tokens", "1K tokens"),
    notice + rates.replace("Standard mode", "Contributor mode")]) {
    expect(() => convertMeta(html, start)).toThrow()
  }
})
