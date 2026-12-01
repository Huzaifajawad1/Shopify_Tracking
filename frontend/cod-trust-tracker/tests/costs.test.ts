import assert from "node:assert/strict";
import { test } from "node:test";
import { pakistanOrderDateRange, pakistanOrderDay, parseSkuCostsCsv, SKU_COST_HEADERS, summarizeOrderContribution } from "../app/services/costs";

const header = SKU_COST_HEADERS.join(",");
const order = { cancelled: false, paymentStatus: "PENDING", hasReturn: false, lines: [
  { sku: "zero-cost", quantity: 1, currentQuantity: 1, unitPriceMinor: 1500n, skuCostMinor: 0n },
  { sku: "paid-cost", quantity: 2, currentQuantity: 2, unitPriceMinor: 3000n, skuCostMinor: 2000n },
] };

test("SKU import accepts integer paisa, preserves SKU case and rejects conflicting file keys", () => {
  assert.deepEqual(parseSkuCostsCsv(`${header}\n"SKU,001",PKR,2024-02-29,0`), [{
    sku: "SKU,001", currency: "PKR", effectiveDate: new Date("2024-02-29T00:00:00.000Z"), unitCostMinor: 0n, sourceRecord: 2,
  }]);
  assert.equal(parseSkuCostsCsv(`${header}\na,PKR,2026-11-27,500\nA,PKR,2026-11-27,900`).length, 2);
  assert.throws(() => parseSkuCostsCsv(`${header}\na,PKR,2026-11-27,500\na,PKR,2026-11-27,900`), /appear once/);
  assert.throws(() => parseSkuCostsCsv(`${header}\na,PKR,2025-02-29,500`), /valid date/);
  assert.throws(() => parseSkuCostsCsv(`${header}\na,PKR,2026-11-27,5.00`), /integer amount/);
  assert.throws(() => parseSkuCostsCsv(`${header}\na,PKR,2026-11-27,-500`), /outside the supported range/);
});

test("orders and SKU effective dates use the same Pakistan day boundary", () => {
  assert.equal(pakistanOrderDay(new Date("2026-11-19T18:59:59Z")), "2026-11-19");
  assert.equal(pakistanOrderDay(new Date("2026-11-19T19:00:00Z")), "2026-11-20");
  assert.deepEqual(pakistanOrderDateRange("2026-11-20", "2026-11-20"), {
    gte: new Date("2026-11-19T19:00:00Z"), lt: new Date("2026-11-20T19:00:00Z"),
  });
  assert.throws(() => pakistanOrderDateRange("2026-11-20", "2026-11-19"), /92 days/);
  assert.throws(() => pakistanOrderDateRange("2025-02-29", "2025-03-01"), /valid date/);
});

test("order contribution uses gross merchandise and retains known costs for incomplete orders", () => {
  const full = summarizeOrderContribution(order);
  assert.equal(full.grossItemsMinor, 7500n);
  assert.equal(full.knownSkuCostMinor, 4000n);
  assert.equal(full.estimatedContributionMinor, 3500n);
  const incomplete = summarizeOrderContribution({ ...order, lines: [order.lines[0], { ...order.lines[1], skuCostMinor: null }] });
  assert.equal(incomplete.estimatedContributionMinor, null);
  assert.equal(incomplete.knownSkuCostMinor, 0n);
  assert.deepEqual(incomplete.missingSkus, ["paid-cost"]);
  assert.deepEqual(incomplete.restrictions, ["Incomplete SKU cost coverage"]);
});

test("refunds, returns, cancellation or changed quantities withhold the estimate", () => {
  assert.equal(summarizeOrderContribution({ ...order, paymentStatus: "PARTIALLY_REFUNDED" }).estimatedContributionMinor, null);
  assert.equal(summarizeOrderContribution({ ...order, cancelled: true }).estimatedContributionMinor, null);
  assert.equal(summarizeOrderContribution({ ...order, hasReturn: true }).estimatedContributionMinor, null);
  assert.equal(summarizeOrderContribution({ ...order, lines: [{ ...order.lines[1], currentQuantity: 1 }] }).estimatedContributionMinor, null);
  assert.equal(summarizeOrderContribution({ ...order, lines: [] }).estimatedContributionMinor, null);
});
