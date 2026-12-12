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
import { catalogView, cachedCatalog, type CatalogAdapter } from "./catalog";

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

export async function serve(root: string, port: number, hostname: string, adapters: CatalogAdapter[] = [], unix?: string, accountFetch = fetch) {
  const local = await loadCatalog(root);
  const config = unix ? bindings(process.env) : [];
  const remote = adapters.map(adapter => cachedCatalog(adapter));
  async function catalog(request: Request) {
    const entries = { ...local };
    for (const provider of await Promise.all(remote.map(cache => cache.get()))) {
      if (provider) entries[provider.id] = provider;
    }
    if (remote.length && !Object.keys(entries).length)
      return Response.json({ error: "Catalog unavailable" }, { status: 503 });
    const body = JSON.stringify(catalogView(entries, new URL(request.url)));
    const etag = '"' + Bun.SHA256.hash(body, "hex") + '"';
    const headers = { "Content-Type": "application/json", "Cache-Control": "private, no-cache", ETag: etag };
    return request.headers.get("If-None-Match") === etag
      ? new Response(null, { status: 304, headers }) : new Response(body, { headers });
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
