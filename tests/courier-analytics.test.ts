import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agingBucket, bestCourierPerCity, csvCell, deliveryRatio, parseAnalyticsFilters, quantile, withRatios,
  type AggregateRow,
} from "../app/services/courier-analytics";

const now = new Date("2026-12-01T10:00:00Z");
const params = (query: string) => new URLSearchParams(query);

test("delivery ratio hides small samples", () => {
  assert.equal(deliveryRatio(8, 2, 10), 0.8);
  assert.equal(deliveryRatio(8, 1, 10), null);
  assert.equal(deliveryRatio(0, 0, 1), null);
});

test("quantiles interpolate", () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([3], 0.9), 3);
  assert.equal(quantile([4, 1, 3, 2], 0.5), 2.5);
  assert.equal(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9.1);
});

test("filters default, validate and bound the range", () => {
  const ok = parseAnalyticsFilters(params(""), now);
  assert.ok(ok.ok);
  assert.equal(ok.filters.to, "2026-12-01");
  assert.equal(ok.filters.minSample, 10);
  assert.equal(parseAnalyticsFilters(params("from=2025-12-01&to=2026-12-01"), now).ok, true);
  assert.equal(parseAnalyticsFilters(params("from=2025-11-30&to=2026-12-01"), now).ok, false);
  assert.equal(parseAnalyticsFilters(params("from=2026-12-02&to=2026-12-01"), now).ok, false);
  assert.equal(parseAnalyticsFilters(params("from=bad"), now).ok, false);
  const f = parseAnalyticsFilters(params("paymentMethod=COD&status=NOPE&provider=TCS&minSample=5000"), now);
  assert.ok(f.ok);
  assert.equal(f.filters.paymentMethod, "COD");
  assert.equal(f.filters.status, null);
  assert.equal(f.filters.provider, "TCS");
  assert.equal(f.filters.minSample, 1000);
});

const row = (provider: string, city: string | null, delivered: number, returned: number, medianDays: number | null = 3): AggregateRow => ({
  provider, city, booked: delivered + returned, delivered, returned, deliveryFailed: 0, inFlight: 0, medianDays, p90Days: null,
});

test("best courier per city needs a minimum sample", () => {
  const rows = withRatios([
    row("A", "Lahore", 18, 2), row("B", "Lahore", 9, 1), row("C", "Lahore", 3, 0),
    row("A", "Quetta", 4, 1), row("B", "Karachi", 20, 0), row("C", "Karachi", 20, 0, 2), row("A", null, 50, 0),
  ], 10);
  const best = bestCourierPerCity(rows, 10);
  assert.deepEqual(best.map((b) => [b.city, b.provider]), [["Karachi", "C"], ["Lahore", "A"]]);
  assert.equal(best[1].compared, 2);
});

test("aging buckets use per-status thresholds", () => {
  assert.equal(agingBucket("IN_TRANSIT", 5), null);
  assert.equal(agingBucket("IN_TRANSIT", 6), "Over threshold");
  assert.equal(agingBucket("IN_TRANSIT", 8), "Over 7 days");
  assert.equal(agingBucket("IN_TRANSIT", 20), "Over 14 days");
  assert.equal(agingBucket("OUT_FOR_DELIVERY", 3), "Over threshold");
  assert.equal(agingBucket("DELIVERED", 30), null);
});

test("csv cells neutralise formulas", () => {
  assert.equal(csvCell("=1+1"), "\"'=1+1\"");
  assert.equal(csvCell("a\"b"), "\"a\"\"b\"");
  assert.equal(csvCell("-5", true), "\"-5\"");
});
