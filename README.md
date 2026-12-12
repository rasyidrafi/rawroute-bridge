# rawroute-bridge

A Bun server for a custom models.dev v2 catalog. It combines local TOML entries
with live NaraRouter metadata under provider ID `bynara`. It does not proxy inference.

Run `bun install` and `bun start`. The default endpoint is
`http://127.0.0.1:3000/experimental/v2.0/api.json`. Set HOST and PORT to
change the binding. GET /health reports server availability.

## Add a provider

Copy `examples/demo` to `providers/<provider-id>`. Edit provider.toml and
place one TOML file per model in its models directory. The provider directory
name and each model's explicit id become the JSON keys. Model IDs may contain
slashes. Each entry needs a name. Prices are USD per million tokens.

All metadata is public. Use environment variable names only, never secrets.
Restart after editing TOML. The live provider reserves the ID `bynara`.
The demo contains fictional data and is used by `bun test`.

Run `bun run typecheck` to check TypeScript.

## Bynara

No login or cookie is needed. The [public pricing feed](https://router.bynara.id/api/pricing)
used by the [dashboard](https://router.bynara.id/models) provides aliases, modalities,
context limits, reasoning flags and current prices. Prices include active promotions.
The bridge multiplies IDR per thousand tokens by 1,000 and divides by the feed's
USD/IDR rate. Free quotas are account benefits, so prices reflect pay-as-you-go rates.
Unreported output limits and tool support are omitted. For image models, the
[image pricing feed](https://router.bynara.id/api/image-pricing) supplies a v2 USD
price per image when all quality and resolution options have the same rate.

To publish only aliases returned for one API key, copy `.env.example` to `.env`,
set `BYNARA_API_KEY` and restart Bun. The key is sent only to
`https://router.bynara.id/v1/models` as a Bearer token. This can exclude image models.
Anyone with access to the bridge can see the resulting list. See the
[NaraRouter docs](https://router.bynara.id/docs) for inference and authentication.

Each server loads a snapshot on startup and refreshes it in the background every
five minutes. Failed refreshes retry after 30, 60, 120, 240 and then 300 seconds.
The previous snapshot remains available for up to one hour from retrieval. Without usable data, catalog routes return HTTP 503.

## Catalog routes

- `/experimental/v2.0/api.json` serves all models with nested USD prices for RawRoute.
- `/api.json` groups models by provider with flat token prices.
- `/models.json` lists canonical models. Unmapped aliases use `provider/alias`.
- `/catalog.json` combines the previous two views as `providers` and `models`.
- `/logos/bynara.svg` redirects to the official NaraRouter icon.

The three legacy JSON routes default to chat. Append `?type=all` or `?type=image`
to include other models or select images. These are local views of the custom
catalog and do not merge the upstream models.dev database.

## Promotional pricing

The [v2 schema](https://github.com/anomalyco/models.dev/blob/dev/packages/core/src/schema-v2.ts)
supports date-based price overrides. For clients like RawRoute that read the base
price, `cost` always contains the currently effective rates. During a promotion,
v2 overrides restore list prices from the first full UTC day after expiry (or
the same day for midnight expiry). The bridge checks the precise cutoff on every
catalog request, including when serving stale data. Clients caching beyond the
cutoff should revalidate with `If-None-Match` or apply the list rates themselves.

Provider offerings in v2 and legacy views include the optional bridge extension
`x_promotion` only while discounted. Its presence indicates an active promotion.
The following example uses illustrative USD prices per million tokens.

```json
{
  "x_promotion": {
    "ends_at": "2026-12-13T13:13:00.000Z",
    "list": { "input": 1, "output": 5, "cache_read": 0.2 },
    "discount_percent": { "input": 50, "output": 40, "cache_read": 50 }
  }
}
```

The end is exclusive. Percentages are computed separately against each positive
list price. Unchanged or unavailable components have no percentage. The public
feed does not provide a start time. Canonical models omit provider-specific prices.
