import { sources, type ProviderSource } from "./sources";
import { textPricing } from "./promotion";
// Local TOML entries have an open schema. Only project known v2 fields.
export type Provider = { id: string; models: Record<string, any>; x_catalog?: { scope: "provider"; access: string; captured_at: string; stale_until: string } };
export function catalogView(catalog: Record<string, unknown>, url: URL) {
  const now = Date.now();
  // Re-evaluate expiration even when the upstream is offline.
  for (const provider of Object.values(catalog) as Provider[]) {
    for (const m of Object.values(provider.models)) {
      if (m.x_subscriber_perk && now >= Date.parse(m.x_subscriber_perk.ends_at)) delete m.x_subscriber_perk;
      if (m.x_offer?.ends_at && now >= Date.parse(m.x_offer.ends_at)) {
        delete m.x_offer;
        delete m.cost;
      }
      const promo = m.x_promotion;
      if (promo && now >= Date.parse(promo.ends_at))
        Object.assign(m, textPricing(promo.list, undefined, now));
    }
  }
  if (url.pathname === "/experimental/v2.0/api.json") return catalog;
  const providers: Record<string, unknown> = Object.create(null);
  const models: Record<string, unknown> = Object.create(null);
  const type = url.searchParams.get("type") || "chat";
  for (const provider of Object.values(catalog) as Provider[]) {
    const entries: Record<string, unknown> = Object.create(null);
    for (const m of Object.values(provider.models)) {
      if (type !== "all" && (m.type ?? "chat") !== type) continue;
      const id = m.canonical_id ?? provider.id + "/" + m.id;
      const input = m.modalities?.input?.map((v: string) => v === "application/pdf" ? "pdf" : v);
      const model = {
        name: m.name, family: m.family, description: m.description,
        type: m.type === "chat" ? undefined : m.type,
        modalities: m.modalities && { ...m.modalities, input },
        attachment: input?.some((v: string) => v !== "text"),
        reasoning: m.capabilities?.reasoning?.supported,
        tool_call: m.capabilities?.tools?.supported,
        temperature: m.capabilities?.temperature, limit: m.limit,
        open_weights: m.open_weights, release_date: m.release_date, last_updated: m.last_updated,
      };
      models[id] = { ...model, id };
      const text = m.cost?.text;
      entries[m.id] = { ...model, id: m.id, canonical_model_id: id, x_promotion: m.x_promotion, x_offer: m.x_offer, x_subscriber_perk: m.x_subscriber_perk,
        cost: text && { input: text.input?.price, output: text.output?.price,
          cache_read: text.input?.cache?.read, cache_write: text.input?.cache?.write } };
    }
    providers[provider.id] = { ...provider, models: entries };
  }
  if (url.pathname === "/models.json") return models;
  return url.pathname === "/catalog.json" ? { providers, models } : providers;
}

// Each publishing adapter owns one refresh loop and one bounded stale snapshot.
export type CatalogAdapter = {
  source: ProviderSource
  load: () => Promise<{ id: string; models: Record<string, unknown> }>
}
export function cachedCatalog({ source, load }: CatalogAdapter, now = Date.now) {
  const { provider, access, scope } = sources[source];
  if (scope !== "provider") throw new Error("Private source rejected");
  let last: Provider | undefined;
  let pending: Promise<void> | undefined;
  let staleUntil = 0, retries = 0, stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  function refresh(): Promise<void> {
    if (pending) return pending;
    clearTimeout(timer);
    pending = Promise.resolve().then(() => load()).then(value => {
      if (value.id !== provider || !Object.keys(value.models).length) throw new Error("Invalid catalog projection");
      const captured = now();
      staleUntil = captured + 3_600_000;
      const x_catalog = { scope, access, captured_at: new Date(captured).toISOString(), stale_until: new Date(staleUntil).toISOString() };
      last = { ...value, x_catalog };
      retries = 0;
    }).catch(() => {
      retries++;
      console.warn(provider + " catalog refresh failed");
    }).finally(() => {
      pending = undefined;
      const delay = retries ? Math.min(300_000, 30_000 * 2 ** (retries - 1)) : 300_000;
      if (!stopped) timer = setTimeout(refresh, delay).unref();
    });
    return pending;
  }
  void refresh();
  function current() {
    return last && now() < staleUntil ? last : undefined;
  }
  return {
    refresh,
    stop() { stopped = true; clearTimeout(timer); },
    get() {
      // Only a cold provider needs an asynchronous read.
      if (!last && pending) return Promise.race([pending, Bun.sleep(1800)]).then(current);
      return current();
    },
  };
}
