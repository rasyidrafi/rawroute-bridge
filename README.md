# rawroute-bridge

A Bun server for a custom models.dev v2 catalog. It serves only local entries.
It does not fetch upstream data or proxy inference requests.

Run `bun install` and `bun start`. The default endpoint is
`http://127.0.0.1:3000/experimental/v2.0/api.json`. Set HOST and PORT to
change the binding. GET /health reports server availability.

## Add a provider

Copy `examples/demo` to `providers/<provider-id>`. Edit provider.toml and
place one TOML file per model in its models directory. The provider directory
name and each model's explicit id become the JSON keys. Model IDs may contain
slashes. Each entry needs a name. Prices are USD per million tokens.

All metadata is public. Use environment variable names only, never secrets.
Restart after editing TOML. The catalog starts empty until you add a provider.
The demo contains fictional data and is used by `bun test`.

Run `bun run typecheck` to check TypeScript.
