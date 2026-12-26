import { sources, type ProviderSource } from "./sources";
import { textPricing } from "./promotion";
// Local TOML entries have an open schema. Only project known v2 fields.
export type Provider = { id: string; models: Record<string, any>; x_catalog?: { scope: "provider"; access: string; captured_at: string; stale_until: string } };
// Expiration only replaces top-level fields. Never edit nested pricing in place.
function expireModel(m: any, now: number) {
  if (m.x_subscriber_perk && now >= Date.parse(m.x_subscriber_perk.ends_at)) delete m.x_subscriber_perk;
  if (m.x_offer?.ends_at && now >= Date.parse(m.x_offer.ends_at)) {
    delete m.x_offer;
    delete m.cost;
  }
  const promo = m.x_promotion;
  if (promo && now >= Date.parse(promo.ends_at))
    Object.assign(m, textPricing(promo.list, undefined, now));
}

// The server owns the outer map, but providers and models belong to the
// adapters. Copy only paths with expired fields, once for all route variants.
export function indexSnapshot(entries: Record<string, unknown>, now: number, types: Set<string>) {
  types.clear();
  let soonest = Infinity;
  for (const key of Object.keys(entries)) {
    const provider = entries[key] as Provider;
    let models = provider.models;
    for (const id of Object.keys(provider.models)) {
      const model = provider.models[id];
      types.add(model.type ?? "chat");
      if (!model.x_promotion && !model.x_offer && !model.x_subscriber_perk) continue;
      let expired = false;
      for (const end of [model.x_promotion?.ends_at, model.x_offer?.ends_at, model.x_subscriber_perk?.ends_at]) {
        if (end == null) continue;
        const at = Date.parse(end);
        if (at <= now) expired = true;
        else if (at < soonest) soonest = at;
      }
      if (expired) {
        if (models === provider.models) models = { ...models };
        models[id] = { ...model };
        expireModel(models[id], now);
      }
    }
    if (models !== provider.models) entries[key] = { ...provider, models };
  }
  return soonest;
}

export function catalogView(catalog: Record<string, unknown>, url: URL) {
  const now = Date.now();
  for (const provider of Object.values(catalog) as Provider[])
    for (const model of Object.values(provider.models)) expireModel(model, now);
  return projectCatalog(catalog, url);
}

export function projectCatalog(catalog: Record<string, unknown>, url: URL) {
  if (url.pathname === "/experimental/v2.0/api.json") return catalog;
  const modelsOnly = url.pathname === "/models.json";
  const combined = url.pathname === "/catalog.json";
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
      if (modelsOnly || combined) models[id] = { ...model, id };
      if (modelsOnly) continue;
      const text = m.cost?.text;
      entries[m.id] = { ...model, id: m.id, canonical_model_id: id, x_promotion: m.x_promotion, x_offer: m.x_offer, x_subscriber_perk: m.x_subscriber_perk,
        cost: text && { input: text.input?.price, output: text.output?.price,
          cache_read: text.input?.cache?.read, cache_write: text.input?.cache?.write } };
    }
    if (!modelsOnly) providers[provider.id] = { ...provider, models: entries };
  }
  if (modelsOnly) return models;
  return combined ? { providers, models } : providers;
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
