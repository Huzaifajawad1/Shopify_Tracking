// Pure helpers for courier analytics: filter parsing, ratios, percentiles, aging and recommendations.
export const MAX_RANGE_DAYS = 366;
export const DEFAULT_MIN_SAMPLE = 10;
const DAY = 86_400_000;

export const shipmentStatuses = [
  "BOOKED", "DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED",
  "REATTEMPT_REQUESTED", "RETURN_IN_TRANSIT", "RETURNED", "DELIVERED",
] as const;
export const returnedStatuses = ["RETURNED", "RETURN_IN_TRANSIT"] as const;
export const inFlightStatuses = ["BOOKED", "DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "REATTEMPT_REQUESTED"] as const;

export type AnalyticsFilters = {
  from: string; to: string; gte: Date; lt: Date;
  provider: string | null; accountId: string | null; city: string | null;
  paymentMethod: "COD" | "PREPAID" | null; status: string | null; source: string | null;
  minSample: number;
};

function pakistanDate(date: Date) {
  return new Date(date.getTime() + 5 * 3_600_000).toISOString().slice(0, 10);
}
function parseDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00+05:00`);
  return Number.isFinite(date.getTime()) && pakistanDate(date) === value ? date : null;
}
const text = (params: URLSearchParams, key: string, max = 120) => {
  const value = (params.get(key) ?? "").trim();
  return value && value.length <= max ? value : null;
};

export function parseAnalyticsFilters(params: URLSearchParams, now = new Date()):
  { ok: true; filters: AnalyticsFilters } | { ok: false; error: string } {
  const to = params.get("to") || pakistanDate(now);
  const from = params.get("from") || pakistanDate(new Date(now.getTime() - 29 * DAY));
  const start = parseDay(from);
  const end = parseDay(to);
  if (!start || !end || start > end) return { ok: false, error: "Enter a valid date range." };
  if (end.getTime() - start.getTime() >= MAX_RANGE_DAYS * DAY) {
    return { ok: false, error: `Choose a date range of ${MAX_RANGE_DAYS} days or fewer.` };
  }
  const payment = params.get("paymentMethod");
  const status = text(params, "status", 40);
  const minRaw = Number.parseInt(params.get("minSample") ?? "", 10);
  return {
    ok: true,
    filters: {
      from, to, gte: start, lt: new Date(end.getTime() + DAY),
      provider: text(params, "provider", 40), accountId: text(params, "accountId"), city: text(params, "city"),
      paymentMethod: payment === "COD" || payment === "PREPAID" ? payment : null,
      status: status && (shipmentStatuses as readonly string[]).includes(status) ? status : null,
      source: text(params, "source", 60),
      minSample: Number.isFinite(minRaw) ? Math.min(Math.max(minRaw, 1), 1000) : DEFAULT_MIN_SAMPLE,
    },
  };
}

/** delivered / (delivered + returned); null when the sample is below the minimum. */
export function deliveryRatio(delivered: number, returned: number, minSample: number): number | null {
  const sample = delivered + returned;
  if (sample <= 0 || sample < minSample) return null;
  return delivered / sample;
}

export function formatRatio(ratio: number | null) {
  return ratio === null ? "Too few results" : `${(ratio * 100).toFixed(1)}%`;
}

/** Linear-interpolated quantile (matches PERCENTILE_CONT). Input need not be sorted. */
export function quantile(values: readonly number[], q: number): number | null {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * Math.min(Math.max(q, 0), 1);
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

export function daysBetween(from: Date, to: Date): number | null {
  const days = (to.getTime() - from.getTime()) / DAY;
  return days >= 0 ? days : null;
}

export type AggregateRow = {
  provider: string; city: string | null;
  booked: number; delivered: number; returned: number; deliveryFailed: number; inFlight: number;
  medianDays: number | null; p90Days: number | null;
};
export type PerformanceRow = AggregateRow & { ratio: number | null; sample: number };

export function withRatios(rows: readonly AggregateRow[], minSample: number): PerformanceRow[] {
  return rows.map((row) => ({
    ...row,
    sample: row.delivered + row.returned,
    ratio: deliveryRatio(row.delivered, row.returned, minSample),
  }));
}

/** Best courier per city: requires a minimum sample, then highest ratio, larger sample, faster median. */
export function bestCourierPerCity(rows: readonly PerformanceRow[], minSample: number) {
  const byCity = new Map<string, PerformanceRow[]>();
  for (const row of rows) {
    if (!row.city || row.ratio === null || row.sample < minSample) continue;
    byCity.set(row.city, [...(byCity.get(row.city) ?? []), row]);
  }
  return [...byCity.entries()].map(([city, candidates]) => {
    const [best] = [...candidates].sort((a, b) =>
      (b.ratio! - a.ratio!) || (b.sample - a.sample)
      || ((a.medianDays ?? Infinity) - (b.medianDays ?? Infinity)) || a.provider.localeCompare(b.provider));
    return { city, provider: best.provider, ratio: best.ratio!, sample: best.sample, compared: candidates.length };
  }).sort((a, b) => a.city.localeCompare(b.city));
}

/** Days a shipment may sit in a status before it counts as stuck. */
export const stuckThresholdDays: Record<string, number> = {
  BOOKED: 3, DISPATCHED: 5, IN_TRANSIT: 5, OUT_FOR_DELIVERY: 2,
  DELIVERY_FAILED: 3, REATTEMPT_REQUESTED: 3, RETURN_IN_TRANSIT: 7,
};
export const agingBuckets = ["Over threshold", "Over 7 days", "Over 14 days"] as const;
export type AgingBucket = (typeof agingBuckets)[number];

export function agingBucket(status: string, ageDays: number): AgingBucket | null {
  const threshold = stuckThresholdDays[status];
  if (threshold === undefined || ageDays <= threshold) return null;
  if (ageDays > 14) return "Over 14 days";
  if (ageDays > 7) return "Over 7 days";
  return "Over threshold";
}

export function csvCell(value: unknown, numeric = false) {
  const raw = String(value ?? "");
  const risky = !numeric && (/^[=+@\-\t\r]/.test(raw.trimStart()) || raw.charCodeAt(0) < 32);
  return `"${(risky ? `'${raw}` : raw).replaceAll('"', '""')}"`;
}

export const moneyKey = (provider: string, city: string | null) => `${provider}\u0000${city ?? ""}`;
