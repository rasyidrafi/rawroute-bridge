import { catalogJSON } from "./sources";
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

export function convertPricing(payload: unknown, images?: Map<string, number>) {
  const { data, usd_to_idr } = payload as Record<string, unknown>;
  const rate = amount(usd_to_idr);
  if (!rate || !Array.isArray(data)) throw new Error("Invalid Bynara pricing");
  const usd = (value: unknown) => amount(value) * 1000 / rate;
  const models: Record<string, unknown> = Object.create(null);
  for (const row of data) {
    const id = row.alias;
    if (typeof id !== "string" || !id.trim() || Object.hasOwn(models, id))
      throw new Error("Invalid Bynara alias");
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
  if (!data.length || !Object.keys(models).length) throw new Error("Empty Bynara catalog");
  return { ...bynara, models };
}

export async function fetchBynara() {
  const [pricing, imagePricing] = await Promise.all([
    catalogJSON("bynaraPricing"),
    catalogJSON("bynaraImages").catch(() => undefined),
  ]);
  const images = new Map<string, number>();
  const rows = (imagePricing as { data?: unknown })?.data;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (typeof row?.alias !== "string" || !Array.isArray(row.prices)) continue;
    const prices = new Set(row.prices.map((p: { price_credits?: number }) => p?.price_credits));
    const price = row.prices[0]?.price_credits;
    if (prices.size === 1 && Number.isFinite(price) && price >= 0) images.set(row.alias, price);
  }
  return convertPricing(pricing, images);
}
