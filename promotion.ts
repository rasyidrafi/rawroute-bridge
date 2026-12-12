export type Rates = { input: number; output: number; cache_read?: number; cache_write?: number };
export type Promotion = {
  ends_at: string;
  list: Rates;
  discount_percent: Partial<Rates>;
};

export function discountRates(current: Rates, list: Rates) {
  const discount_percent: Partial<Rates> = {};
  for (const key of ["input", "output", "cache_read", "cache_write"] as const) {
    const base = list[key], price = current[key];
    if (base && price != null && price < base)
      discount_percent[key] = Number(((1 - price / base) * 100).toFixed(6));
  }
  return { list, discount_percent };
}

export function promotion(current: Rates, list: Rates, ends: string): Promotion {
  return { ends_at: new Date(ends).toISOString(), ...discountRates(current, list) };
}

export function textPricing(current: Rates, promo?: Promotion, now = Date.now()) {
  const cache = (rates: Rates) => rates.cache_read == null && rates.cache_write == null ? undefined : { read: rates.cache_read, write: rates.cache_write };
  const active = promo && now < Date.parse(promo.ends_at) ? promo : undefined;
  const rates = active ? current : promo?.list ?? current;
  // models.dev date comparisons use calendar dates. The extension carries the exact instant.
  const when = active && { date: { gte: new Date(Math.ceil(Date.parse(active.ends_at) / 86400000) * 86400000)
    .toISOString().slice(0, 10) } };
  return {
    x_promotion: active,
    cost: { text: {
      input: { price: rates.input, cache: cache(rates),
        overrides: active && [{ when, price: active.list.input, cache: cache(active.list) }] },
      output: { price: rates.output, overrides: active && [{ when, price: active.list.output }] },
    } },
  };
}
