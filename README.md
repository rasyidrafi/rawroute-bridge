# rawroute-bridge

A Bun server for a custom models.dev v2 catalog. It combines local TOML entries
with nine public provider feeds. A private Unix socket also supports account reads.

Run `bun install` and `bun start`. The default endpoint is
`http://127.0.0.1:3000/experimental/v2.0/api.json`. Set HOST and PORT to
change the binding. GET /health reports server availability.

## Add a provider

Copy `examples/demo` to `providers/<provider-id>`. Edit provider.toml and
place one TOML file per model in its models directory. The provider directory
name and each model's explicit id become the JSON keys. Model IDs may contain
slashes. Each entry needs a name. Prices are USD per million tokens.

All metadata is public. Use environment variable names only, never secrets.
Restart after editing TOML. The live providers reserve the IDs in [catalogAdapters](index.ts).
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

The public catalog contains provider-wide offers. The old `BYNARA_API_KEY`
catalog filter is retired. The private account view queries `/v1/models` with
the selected inference key and returns exact IDs in `accessibleModels`. Missing
aliases may belong to other endpoints. See the [NaraRouter docs](https://router.bynara.id/docs).

## Kenari

[Model IDs](https://kenari.id/v1/models) define the inventory. Join exact IDs
to the [public price sheet](https://kenari.id/api/public/pricing). A pricing-only
row does not establish that the provider serves the model. Convert micro-IDR per
million tokens to USD per million by dividing by 1,000,000 and `usd_idr_rate`.
The reported price already includes any discount. Use `promo.original` for
the list price and derive each component's percentage once. Epoch seconds are
converted to ISO instants. Ignore future offers, teasers and market comparisons.
The bridge supports ordinary context tiers and flat chat promotions. A combined
tiered promotion fails refresh until the per-tier schedule can be represented
safely. Unsupported media rates stay absent.

RawRoute joins exact IDs with models.dev. It retains existing names, family,
context and upstream-only entries. Live provider rates and promotions take
precedence. A catalog outage leaves upstream results readable. An incomplete
sync cannot replace stored linked prices and promotional cutoffs.

## Additional catalogs

| ID | Public data | Coverage |
| --- | --- | --- |
| `tokenharbor` | [Model page](https://tokenharbor.ai/models) | JSON from Flight scripts, exact aliases including speed variants and separate free routes, verified context thresholds |
| `tokenrouter` | [Model page](https://www.tokenrouter.com/models) and its public pricing API | Exact IDs, default-group rates, context tiers and campaign badges. API rates already include discounts. Fixed media charges are separate from token prices. |
| `longcat` | [Pricing](https://longcat.ai/platform/docs/pricing/longcat-2.5) | LongCat-2.5 text rates only |
| `meta` | [Rate sheet](https://dev.meta.ai/docs/pricing-rate-limits) | Muse Ember 1.1 standard and dated free rates only |
| `opendesign` | [Price feed](https://amr-api.open-design.ai/api/v1/public/model-prices) | Text routes with USD rates and long-context pricing |
| `nous` | [Nous Portal](https://inference-api.nousresearch.com/v1/models) | Public model IDs, capabilities and per-token prices. Conditional pricing stays in `x_nous`. Undated `x_offer` entries carry free status or original rates and component discounts until the snapshot goes stale. Listing a model does not establish key access, plan, balance or quota. |
| `openrouter` | [Model API](https://openrouter.ai/api/v1/models) | Base rates and public metadata. RawRoute excludes batch-only additions and retains existing upstream rates for overlaps. Conditional prices remain in `x_openrouter`. |

## Catalog freshness

Each live adapter loads a snapshot on startup and refreshes it in the background every
five minutes. Failed refreshes retry after 30, 60, 120, 240 and then 300 seconds.
Each snapshot has a one-hour stale limit. A failed source does not remove
other providers. Without usable data, catalog routes return HTTP 503.
The v2 `x_catalog` marker carries `scope`, `access`, `captured_at` and
`stale_until`. RawRoute imports only registered provider-scoped feeds.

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
list price. Unchanged or unavailable components have no percentage. Canonical models omit provider-specific prices.

When the provider confirms an offer without a complete list price or deadline,
`x_offer` includes `kind` (`free` or `discount`) and an optional exclusive
`ends_at`. RawRoute displays a nonnumeric badge. When a timed offer lacks
a fallback price, RawRoute skips writing the temporary rate into linked
pricing. At the cutoff the bridge omits that rate until a fresh feed supplies it.

## Account API v1

Available only with `BRIDGE_SOCKET`. Restrict the socket directory to RawRoute
and the bridge. Possession of socket access implies trust in the caller.
TCP serves the catalog only. The bridge performs on-demand reads and returns
`Cache-Control: no-store`. It keeps no account database or raw snapshot history.

- `GET /v1/account/providers` returns detection rules and credential mode.
  RawRoute supplies `X-Workspace-Id`. Managed targets are scoped to that workspace.
- `POST /v1/account` takes `X-Account-Provider`, `X-Workspace-Id`,
  `X-Provider-Id` and `X-Key-Id` from the server's committed key selection.
  Inference mode sends `Authorization: Bearer <selected key>`. Bridge mode
  sends `X-Key-Digest` and rejects an Authorization header.

[The response types](account/types.ts) describe balance, quota, usage and
model access, and private offers. Money uses major currency units. Decimal balance strings retain
source precision. Counts are unscaled, percentages range from 0 to 100 and
timestamps are ISO 8601. An expiry with an unknown timezone stays in `expiresText` as provider-local text. Each successful section carries the credential kind,
scope and capture timestamp in `provenance`. Missing sections without an error
are optional. A failed section sets `partial` when other data is usable.

## Private credentials

Without a binding, Kenari uses the selected inference key for account and
usage reads. Token Harbor reads allowance and model access. Bynara, LongCat,
OpenDesign and Meta read the selected key’s model IDs. OpenRouter reads
`/key` spending limits and `/models/user`. Returned models describe what the
endpoint lists for this key. A successful inference call is not guaranteed.

Optional credentials belong in the bridge checkout’s ignored `.env`. Use
[.env.example](.env.example), file mode 0600 and a separate uppercase label
per target. For Compose, use one raw unquoted line per variable. Only include
the necessary Cookie header value for the listed origin. Omit the header name.
Docker administrators can inspect container environments. Keep configuration,
command output and logs private.

Set `<PROVIDER>_<LABEL>_BINDING` to
`workspaceId/providerId/apiKeyId/sha256`. Use internal RawRoute IDs. The
default workspace ID is `default`. The provider instance ID differs from the
catalog ID. To compute the lowercase digest without typing a key into shell
history, run this locally and enter the selected inference key at the prompt.

```sh
python3 -c 'import getpass,hashlib; print(hashlib.sha256(getpass.getpass("Inference key ").encode()).hexdigest())'
```

Each session block needs both `_SESSION_COOKIE` and `_SUBJECT` under the
same prefix as `_BINDING`. For example, Bynara uses `BYNARA_PERSONAL_BINDING`,
`BYNARA_PERSONAL_SUBJECT` and `BYNARA_PERSONAL_SESSION_COOKIE`.

| Prefix | Cookie origin | Required subject | Account read |
| --- | --- | --- | --- |
| BYNARA | router.bynara.id | `/api/auth/session` → `user.id` | IDR credits, daily allowances, RPM, private offers |
| TOKENHARBOR | tokenharbor.ai | billing page `userId` UUID | Paid, trial and unlocked bonus USD |
| LONGCAT | longcat.ai | `/api/v1/user-current?includeAccountInfo=true` → `data.userId` | Current token pack |
| OPENDESIGN | amr-api.open-design.ai | `workspaceId:workspaceMemberId` from current workspace | Credit windows, wallet USD and plan end |
| MUSE_CODE | dev.meta.ai | Numeric team ID | Muse Code subscription usage independent of Meta API spend |

Bynara and Token Harbor combine independent session and key reads. For the
other bound providers, RawRoute sends only the digest for the selected target.
Bound views replace key discovery for that target. No failed read automatically
switches accounts. An expired session requires a fresh cookie for the expected
identity. Dashboard endpoints may change or require more than a cookie.

For OpenRouter, bind `OPENROUTER_TEAM_MANAGEMENT_KEY` to
`OPENROUTER_TEAM_BINDING` using an expiring [read-only organization
key](https://openrouter.ai/docs/guides/overview/auth/management-api-keys).
The organization’s credit balance and total usage cover all its keys.

Antigravity requires an explicit binding to a local row. On the signed-in
host run `agy usage --json | bun --no-env-file account/antigravity.ts`
from this repo. Put only the one-line projection in
`ANTIGRAVITY_PERSONAL_USAGE_SNAPSHOT`. Never copy CLI credentials. Refresh
the snapshot within one hour. No background login or CLI runs in Docker.

Recreate the bridge after changing its environment. Restarting an existing
container keeps its old environment. Rotate the binding digest when replacing
an inference key. Duplicate targets and malformed bindings fail startup.
Verify that each upstream account belongs to the selected local target.
A local digest alone cannot establish upstream account ownership.

## Browser-hosted usage summaries

For Kenari, Bynara, Token Harbor, LongCat and OpenDesign you can keep the signed-in
session on another computer. Pair one local key per provider with
`<PROVIDER>_PRIMARY_BINDING` and `<PROVIDER>_PRIMARY_SUMMARY=1`. Omit the
cookie and subject for that binding. The browser host pins the expected
identity at enrollment and transfers only selected amounts, limits and times.

Kenari supports summary-only bindings for its [subscriber event](https://kenari.id/overview).
Use `KENARI_PRIMARY_BINDING` and `KENARI_PRIMARY_SUMMARY=1` for the key in
the enrolled workspace. The browser reads the daily Qwen allowance. The
inference key still supplies balance, plan limits and usage. Input and output
share 10 million free tokens per workspace daily until 07:00 WIB on December
18, 2026. The public catalog keeps the paid fallback and its separate sale.
The counter expires at the next 07:00 WIB reset or after one hour.

Mount a private directory read-only at `BRIDGE_USAGE_DIR` (Compose uses
`/usage`). The [reader](account/summary.ts) accepts one regular owner-only
`<provider>.json` per configured provider. A missing, invalid, future or
hour-old summary leaves live key results available. Replacement files are
read on the next account refresh. Key-based model discovery still runs
against the registered inference host. The two LongCat origins
`api.longcat.ai` and `api.longcat.chat` stay separate.

## Adding a source

Register the fixed HTTPS endpoint, credential kind and data scope in
[sources.ts](sources.ts). Each source gets only its declared credential.
Use a documented read-only endpoint when possible. Never silently escalate
a failed key read to a browser session. A session is a separate operation.

Only a reviewed projection of provider-wide data may enter the catalog cache.
A future login-only public catalog requires its own
`<PROVIDER>_CATALOG_SESSION_COOKIE` or `<PROVIDER>_CATALOG_MANAGEMENT_KEY`.
The reserved CATALOG label keeps these separate from account bindings.
Prove that fields are invariant across accounts before enabling publication.
When in doubt, keep the source private. Register a catalog loader in
[index.ts](index.ts) and explicitly allow the provider ID in RawRoute.
For private reads add rules, a typed mapping and tests under `account/`.
