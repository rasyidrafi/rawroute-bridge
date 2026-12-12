import { promotion, textPricing } from "./promotion";
const origin = "https://router.bynara.id";
export const bynara = {
  id: "bynara", name: "NaraRouter", doc: origin + "/docs",
  env: ["BYNARA_API_KEY"], api: origin + "/v1", npm: "@ai-sdk/openai-compatible",
};

function amount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error("Invalid Bynara price or limit");
  return value;
}

export function convertPricing(payload: unknown, allowed?: Set<string>, images?: Map<string, number>) {
  const { data, usd_to_idr } = payload as Record<string, unknown>;
  const rate = amount(usd_to_idr);
  if (!rate || !Array.isArray(data)) throw new Error("Invalid Bynara pricing");
  const usd = (value: unknown) => amount(value) * 1000 / rate;
  const models: Record<string, unknown> = Object.create(null);
  for (const row of data) {
    const id = row.alias;
    if (typeof id !== "string" || !id.trim() || Object.hasOwn(models, id))
      throw new Error("Invalid Bynara alias");
    if (allowed && !allowed.has(id)) continue;
    if (row.supports_transcription || row.supports_video_generation) continue;
    const image = row.supports_image_generation === true;
    const input = ["text"];
    if (row.supports_vision) input.push("image");
    if (row.supports_pdf_input) input.push("application/pdf");
    if (row.supports_audio_input) input.push("audio");
    if (row.supports_video_input) input.push("video");
    const read = row.cache_read_credit_per_1k;
    const rates = {
      input: usd(row.input_credit_per_1k ?? (image ? 0 : undefined)),
      output: usd(row.output_credit_per_1k ?? (image ? 0 : undefined)),
      cache_read: read == null ? undefined : usd(read),
    };
    const d = row.discount;
    const promo = d && promotion(rates, {
      input: usd(d.list_input_credit_per_1k), output: usd(d.list_output_credit_per_1k),
      cache_read: d.list_cache_read_credit_per_1k == null ? rates.cache_read : usd(d.list_cache_read_credit_per_1k),
    }, d.ends_at);
    const perImage = images?.get(id);
    models[id] = {
      id, name: typeof row.display_name === "string" && row.display_name.trim() || id,
      type: image ? "image" : "chat",
      modalities: { input, output: [image ? "image" : "text"] },
      capabilities: { reasoning: { supported: row.reasoning === true } },
      limit: row.max_context_tokens == null ? {} : { context: amount(row.max_context_tokens) },
      ...(image ? { cost: perImage == null ? undefined : {
        image: { output: { unit: "image", price: amount(perImage) / rate } },
      } } : textPricing(rates, promo)),
      api: image ? { images: { base_url: "https://api-images.bynara.id/v1" } }
        : { "chat-completions": { base_url: bynara.api, sdk: { aisdk: bynara.npm } } },
    };
  }
  if (!data.length || (!allowed && !Object.keys(models).length)) throw new Error("Empty Bynara catalog");
  return { ...bynara, models };
}

export async function fetchBynara(key?: string) {
  async function get<T = { id: string }>(path: string, token?: string) {
    const response = await fetch(origin + path, {
      redirect: "error", signal: AbortSignal.timeout(10000),
      headers: token ? { Authorization: "Bearer " + token } : {},
    });
    if (!response.ok) throw new Error("Bynara HTTP " + response.status);
    return await response.json() as { data: T[] };
  }
  const [pricing, access, imagePricing] = await Promise.all([
    get("/api/pricing"), key ? get("/v1/models", key) : undefined,
    get<{ alias: string; prices: { price_credits: number }[] }>("/api/image-pricing").catch(() => undefined),
  ]);
  const images = new Map<string, number>();
  for (const row of imagePricing?.data ?? []) {
    const prices = new Set(row.prices.map(p => p.price_credits));
    if (prices.size === 1) images.set(row.alias, row.prices[0]!.price_credits);
  }
  return convertPricing(pricing, access && new Set(access.data.map(m => m.id)), images);
}

// A single refresh loop per server. Keep serving the last good snapshot during refresh.
export function cachedBynara(load: typeof fetchBynara, now = Date.now) {
  let last: Awaited<ReturnType<typeof load>> | undefined;
  let pending: Promise<void> | undefined;
  let staleUntil = 0, retries = 0, stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  function refresh(): Promise<void> {
    if (pending) return pending;
    clearTimeout(timer);
    pending = Promise.resolve().then(() => load()).then(value => {
      last = value;
      staleUntil = now() + 3_600_000;
      retries = 0;
    }).catch(() => {
      retries++;
      console.warn("Bynara refresh failed");
    }).finally(() => {
      pending = undefined;
      const delay = retries ? Math.min(300_000, 30_000 * 2 ** (retries - 1)) : 300_000;
      if (!stopped) timer = setTimeout(refresh, delay).unref();
    });
    return pending;
  }
  void refresh();
  return {
    refresh,
    stop() { stopped = true; clearTimeout(timer); },
    async get() {
      if (!last) await pending;
      if (!last || now() >= staleUntil) return undefined;
      return last;
    },
  };
}
