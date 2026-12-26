import { fetchTokenRouter } from "./tokenrouter";
import { fetchLongCat } from "./longcat";
import { fetchMeta } from "./meta";
import { fetchOpenDesign } from "./opendesign";
import { fetchNous, fetchOpenRouter } from "./openrouter";
import { fetchTokenHarbor } from "./tokenharbor";
import { fetchKenari } from "./kenari";
import { bindings } from "./account/bindings";
import { account, capabilities } from "./account";
import { fetchBynara } from "./bynara";
import { catalogView, cachedCatalog, type CatalogAdapter, type Provider } from "./catalog";

import { join } from "node:path";
import { readdirSync, rmSync } from "node:fs";

async function readEntry(path: string) {
  const entry = Bun.TOML.parse(await Bun.file(path).text()) as Record<string, unknown>;
  if (typeof entry.name !== "string" || !entry.name.trim()) {
    throw new Error(`Missing name in ${path}`);
  }
  return entry;
}

export async function loadCatalog(root: string) {
  const catalog: Record<string, unknown> = Object.create(null);
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const path = join(root, dir.name);
    const provider = await readEntry(join(path, "provider.toml"));
    const models: Record<string, unknown> = Object.create(null);
    const modelDir = join(path, "models");
    for (const file of readdirSync(modelDir).sort()) {
      if (!file.endsWith(".toml")) continue;
      const model = await readEntry(join(modelDir, file));
      const id = model.id;
      if (typeof id !== "string" || !id.trim() || Object.hasOwn(models, id)) {
        throw new Error(`Missing or duplicate model ID in ${dir.name}/models/${file}`);
      }
      models[id] = model;
    }
    catalog[dir.name] = { ...provider, id: dir.name, models };
  }
  return catalog;
}

// RFC 9110 §13.1.2: If-None-Match matches on the weak comparison function
// for GET/HEAD, as a comma-separated list, "*" matching any current
// representation. Compared without re-serializing the catalog.
function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (!header || !etag) return false;
  const current = etag.startsWith("W/") ? etag.slice(2) : etag;
  for (const part of header.split(",")) {
    const tag = part.trim();
    if (tag === "*") return true;
    const normalized = tag.startsWith("W/") ? tag.slice(2) : tag;
    if (normalized === current) return true;
  }
  return false;
}

export async function serve(root: string, port: number, hostname: string, adapters: CatalogAdapter[] = [], unix?: string, accountFetch = fetch) {
  const local = await loadCatalog(root);
  const config = unix ? bindings(process.env) : [];
  const remote = adapters.map(adapter => cachedCatalog(adapter));
  type Rendered = { body: Blob; etag: string };
  const rendered = new Map<string, Rendered>();
  const knownTypes = new Set(["chat", "all", "image"]);
  const snapshotTypes = new Set<string>();
  let entries = local;
  let renderedSource: unknown[] | undefined;
  let renderedExpires = Infinity;
  // Use the time before rendering so a boundary crossed during rendering is not lost.
  function indexSnapshot(entries: Record<string, unknown>, now: number): number {
    snapshotTypes.clear();
    let soonest = Infinity;
    for (const provider of Object.values(entries) as { models: Record<string, any> }[]) {
      for (const model of Object.values(provider.models)) {
        snapshotTypes.add(model.type ?? "chat");
        for (const end of [model?.x_promotion?.ends_at, model?.x_offer?.ends_at, model?.x_subscriber_perk?.ends_at]) {
          const at = typeof end === "string" ? Date.parse(end) : NaN;
          if (Number.isFinite(at) && at > now && at < soonest) soonest = at;
        }
      }
    }
    return soonest;
  }
  function sameSource(a: unknown[] | undefined, b: unknown[]): boolean {
    return !!a && a.length === b.length && a.every((value, i) => value === b[i]);
  }
  function respond(request: Request, hit: Rendered): Response {
    const headers = { "Content-Type": "application/json", "Cache-Control": "private, no-cache", ETag: hit.etag };
    return ifNoneMatchMatches(request.headers.get("if-none-match"), hit.etag)
      ? new Response(null, { status: 304, headers }) : new Response(hit.body, { headers });
  }
  function catalog(request: Request) {
    const reads = remote.map(cache => cache.get());
    if (reads.every((value): value is Provider | undefined => !(value instanceof Promise)))
      return render(request, reads);
    return Promise.all(reads).then(providers => render(request, providers));
  }
  function render(request: Request, providers: (Provider | undefined)[]) {
    const url = new URL(request.url);
    const type = url.searchParams.get("type") || "chat";
    const now = Date.now();
    // Remote refresh and stale eviction both replace provider references.
    if (!sameSource(renderedSource, providers) || now >= renderedExpires) {
      const next = { ...local };
      for (const provider of providers) {
        if (provider) next[provider.id] = provider;
      }
      rendered.clear();
      if (remote.length && !Object.keys(next).length) {
        entries = local;
        renderedSource = undefined;
        snapshotTypes.clear();
        return Response.json({ error: "Catalog unavailable" }, { status: 503 });
      }
      renderedExpires = indexSnapshot(next, now);
      renderedSource = providers;
      entries = next;
    }
    // All absent types produce the same empty projection per route. Don't
    // retain arbitrary query strings or alias custom types that do exist.
    let key: string | undefined;
    if (url.pathname === "/experimental/v2.0/api.json") key = "v2";
    else if (knownTypes.has(type)) key = url.pathname + ":" + type;
    else if (!snapshotTypes.has(type)) key = url.pathname + ":empty";
    const cached = key && rendered.get(key);
    if (cached) return respond(request, cached);
    // catalogView applies expiry by mutating models; isolate the source snapshot.
    const body = JSON.stringify(catalogView(structuredClone(entries), url));
    // Encode once; every response can share the immutable UTF-8 bytes.
    const hit: Rendered = { body: new Blob([body]), etag: '"' + Bun.SHA256.hash(body, "hex") + '"' };
    if (key) rendered.set(key, hit);
    return respond(request, hit);
  }
  if (unix) rmSync(unix, { force: true });
  const server = Bun.serve({
    ...(unix ? { unix } : { port, hostname }),
    routes: {
      "/v1/account/providers": { GET: request => unix ? capabilities(request, config) : new Response(null, { status: 404 }) },
      "/v1/account": { POST: request => unix ? account(request, config, accountFetch) : new Response(null, { status: 404 }) },
      "/experimental/v2.0/api.json": { GET: catalog },
      "/api.json": { GET: catalog },
      "/models.json": { GET: catalog },
      "/catalog.json": { GET: catalog },
      "/logos/bynara.svg": { GET: () => Response.redirect("https://router.bynara.id/logo-icon-light.svg") },
      "/health": { GET: () => Response.json({ ok: true }) },
    },
    fetch: () => new Response("Not found", { status: 404 }),
  });
  return {
    url: server.url,
    stop(force?: boolean) { for (const cache of remote) cache.stop(); return server.stop(force); },
  };
}

export const catalogAdapters: CatalogAdapter[] = [
  { source: "bynaraPricing", load: fetchBynara },
  { source: "kenariPricing", load: fetchKenari },
  { source: "longcatPricing", load: fetchLongCat },
  { source: "metaPricing", load: fetchMeta },
  { source: "opendesignPricing", load: fetchOpenDesign },
  { source: "nousModels", load: fetchNous },
  { source: "openrouterModels", load: fetchOpenRouter },
  { source: "tokenharborModels", load: fetchTokenHarbor },
  { source: "tokenrouterPricing", load: fetchTokenRouter },
];

if (import.meta.main) {
  const server = await serve(join(import.meta.dir, "providers"),
    Number(process.env.PORT ?? 3000), process.env.HOST ?? "127.0.0.1",
    catalogAdapters, process.env.BRIDGE_SOCKET);
  console.log(process.env.BRIDGE_SOCKET || new URL("/experimental/v2.0/api.json", server.url).href);
}
