// Pure helpers for the sales/items and return analytics reports. No database access here.
import { safeCsv } from "./finance";

export const TOP_PRODUCTS_PER_COURIER = 5;

/** Returned parcels divided by parcels with a final outcome (delivered or returned). Null below the minimum sample. */
export function returnRate(returned: number, delivered: number, minSample: number): number | null {
  const sample = returned + delivered;
  if (sample <= 0 || sample < minSample) return null;
  return returned / sample;
}

export const formatPercent = (value: number | null) => (value === null ? "Too few results" : `${(value * 100).toFixed(1)}%`);

/** Product label for a line: SKU when present, otherwise the title. Trimmed and capped. */
export function productKey(sku: string | null | undefined, title: string) {
  const label = (sku?.trim() || title.trim() || "Unnamed item").replace(/\s+/g, " ");
  return label.length > 80 ? `${label.slice(0, 77)}...` : label;
}

export type ProductUnits = { provider: string; product: string; units: number };

/** Highest units first, ties by name, at most `limit` per courier. */
export function topProductsPerCourier(rows: readonly ProductUnits[], limit = TOP_PRODUCTS_PER_COURIER) {
  const byCourier = new Map<string, ProductUnits[]>();
  for (const row of rows) byCourier.set(row.provider, [...(byCourier.get(row.provider) ?? []), row]);
  const out = new Map<string, ProductUnits[]>();
  for (const [provider, list] of byCourier) {
    out.set(provider, [...list].sort((a, b) => b.units - a.units || a.product.localeCompare(b.product)).slice(0, limit));
  }
  return out;
}

export type SalesRow = {
  provider: string; currency: string; parcels: number; orders: number; units: number; revenueMinor: bigint;
  codBookedMinor: bigint; codDeliveredMinor: bigint; courierReportedMinor: bigint; bankVerifiedMinor: bigint;
};

export function salesCsv(rows: readonly SalesRow[], products: ReadonlyMap<string, readonly ProductUnits[]>) {
  const lines: (string | number | bigint | null)[][] = [[
    "section", "courier", "currency", "parcels", "orders", "units", "revenue_minor", "cod_booked_minor", "cod_delivered_minor",
    "courier_reported_minor", "bank_verified_minor", "product", "product_units",
  ]];
  for (const r of rows) {
    lines.push(["courier", r.provider, r.currency, r.parcels, r.orders, r.units, r.revenueMinor, r.codBookedMinor, r.codDeliveredMinor,
      r.courierReportedMinor, r.bankVerifiedMinor, "", ""]);
  }
  for (const [provider, list] of products) {
    for (const p of list) lines.push(["product", provider, "", "", "", "", "", "", "", "", "", p.product, p.units]);
  }
  return safeCsv(lines);
}

export type ReturnGroupRow = { key: string; delivered: number; returned: number; deliveryFailed: number; booked: number };

export function returnCsv(sections: Record<string, readonly (ReturnGroupRow & { rate: number | null })[]>, reasons: readonly { source: string; courier: string; reason: string; count: number }[]) {
  const lines: (string | number | bigint | null)[][] = [["section", "name", "booked", "delivered", "returned", "delivery_failed", "return_rate"]];
  for (const [section, rows] of Object.entries(sections)) {
    for (const r of rows) lines.push([section, r.key, r.booked, r.delivered, r.returned, r.deliveryFailed, r.rate === null ? "" : r.rate.toFixed(4)]);
  }
  lines.push([], ["reason_source", "courier", "reason", "count"]);
  for (const r of reasons) lines.push([r.source, r.courier, r.reason, r.count]);
  return safeCsv(lines.filter((l) => l.length));
}
