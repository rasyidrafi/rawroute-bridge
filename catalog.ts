import { textPricing } from "./promotion";
// Local TOML entries have an open schema. Only project known v2 fields.
type Provider = { id: string; models: Record<string, any> };
export function catalogView(catalog: Record<string, unknown>, url: URL) {
  const now = Date.now();
  // Re-evaluate expiration even when the upstream is offline.
  for (const provider of Object.values(catalog) as Provider[]) {
    for (const m of Object.values(provider.models)) {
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
      entries[m.id] = { ...model, id: m.id, canonical_model_id: id, x_promotion: m.x_promotion,
        cost: text && { input: text.input?.price, output: text.output?.price,
          cache_read: text.input?.cache?.read, cache_write: text.input?.cache?.write } };
    }
    providers[provider.id] = { ...provider, models: entries };
  }
  if (url.pathname === "/models.json") return models;
  return url.pathname === "/catalog.json" ? { providers, models } : providers;
}
