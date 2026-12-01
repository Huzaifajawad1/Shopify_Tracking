import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { BANK_HEADERS } from "../app/services/finance";
import { parsePrepaidGatewayCsv, PREPAID_GATEWAY_HEADERS } from "../app/services/prepaid-settlements";

function gatewayCsv(...rows: string[]) {
  return [PREPAID_GATEWAY_HEADERS.join(","), ...rows].join("\n");
}

const sample = "GATEWAY-1,2026-11-25,PKR,ENTRY-1,gid://shopify/Order/101,250000,0,10000,2000,0,238000";

test("the gateway template keeps captures, refunds, costs, and signed adjustments exact", () => {
  const [payout] = parsePrepaidGatewayCsv(gatewayCsv(
    sample,
    "GATEWAY-1,2026-11-25,PKR,REFUND-1,gid://shopify/Order/101,0,30000,0,0,-125,-30125",
  ));
  assert.equal(payout.currency, "PKR");
  assert.equal(payout.captured, 250000n);
  assert.equal(payout.refunded, 30000n);
  assert.equal(payout.fees, 10000n);
  assert.equal(payout.tax, 2000n);
  assert.equal(payout.adjustment, -125n);
  assert.equal(payout.net, 207875n);
  assert.deepEqual(payout.entries, [{ orderId: "gid://shopify/Order/101" }, { orderId: "gid://shopify/Order/101" }]);
});

test("the gateway template rejects repeated entry IDs, mixed payout currencies, and inconsistent money", () => {
  assert.throws(() => parsePrepaidGatewayCsv(gatewayCsv(sample, sample.replace("GATEWAY-1", "GATEWAY-2"))), /entry_reference is repeated/);
  assert.throws(() => parsePrepaidGatewayCsv(gatewayCsv(sample, sample.replace("PKR,ENTRY-1", "USD,ENTRY-2"))), /conflicting dates or currencies/);
  assert.throws(() => parsePrepaidGatewayCsv(gatewayCsv(sample.replace(",238000", ",237999"))), /must equal captured/);
  assert.throws(() => parsePrepaidGatewayCsv(gatewayCsv(sample.replace("2026-11-25", "2026-02-30"))), /valid calendar date/);
  assert.throws(() => parsePrepaidGatewayCsv(gatewayCsv(sample.replace("gid://shopify/Order/101", "Provider-123"))), /exact Shopify Order GID/);
});

const testDatabase = process.env.OPERATIONS_TEST_DATABASE_URL;

test("prepaid payout preview links only shop orders in the same currency and keeps cash unallocated", {
  skip: !testDatabase ? "Set OPERATIONS_TEST_DATABASE_URL to a disposable migrated database." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabase!;
  const { default: db } = await import("../app/db.server");
  const { previewPrepaidSettlements } = await import("../app/services/prepaid-settlements.server");
  const run = randomUUID().slice(0, 8);
  const shop = "gateway-" + run + ".myshopify.com";
  const foreignShop = "gateway-other-" + run + ".myshopify.com";
  const stamp = new Date("2026-11-24T10:00:00Z");
  const order = (scope: string, id: string, currency: string, paymentMethod = "PREPAID") => ({
    shop: scope, externalId: "gid://shopify/Order/" + id, name: "#1001",
    source: "web", currency, paymentMethod, totalMinor: 250000n,
    orderDate: stamp, sourceUpdatedAt: stamp, paymentStatus: "PAID",
  });
  try {
    await db.merchantOrder.createMany({ data: [
      order(shop, "101", "PKR"), order(foreignShop, "102", "PKR"), order(shop, "103", "USD"), order(shop, "104", "PKR", "COD"),
    ] });
    const gateway = gatewayCsv(
      sample,
      ...["102", "103", "104"].map((id) =>
        "GATEWAY-1,2026-11-25,PKR,ENTRY-" + id + ",gid://shopify/Order/" + id + ",100,0,0,0,0,100",
      ),
      "GATEWAY-1,2026-11-25,PKR,ENTRY-NO-ORDER,,100,0,0,0,0,100",
    );
    const bank = [BANK_HEADERS.join(","), "CREDIT-1,2026-11-26,GATEWAY-1,PKR,238400"].join("\n");
    const preview = await previewPrepaidSettlements(shop, gateway, bank);
    assert.equal(preview.entryCount, 5);
    assert.equal(preview.payouts[0].matchedEntries, 1);
    assert.equal(preview.payouts[0].missingOrderId, 1);
    assert.equal(preview.payouts[0].unavailableOrders, 2);
    assert.equal(preview.payouts[0].orderCurrencyMismatches, 1);
    assert.equal(preview.payouts[0].bankCandidate, "CREDIT-1");
    assert.equal(preview.payouts[0].bankReviewReason, null);
    assert.equal(preview.candidateCount, 1);
    const withoutBank = await previewPrepaidSettlements(shop, gateway);
    assert.equal(withoutBank.candidateCount, 0);
    assert.equal(withoutBank.payouts[0].bankReviewReason, null);
    const reviewCases = [
      [bank.replace(",GATEWAY-1,", ",,"), "missingReference"],
      [bank.replace(",PKR,", ",USD,"), "currencyMismatch"],
      [bank.replace("238400", "238399"), "amountMismatch"],
      [bank.replace("2026-11-26", "2026-11-24"), "bookedTooEarly"],
      [bank + "\nCREDIT-2,2026-11-26,GATEWAY-1,PKR,238400", "ambiguousReference"],
    ] as const;
    for (const [credits, reason] of reviewCases) {
      const review = await previewPrepaidSettlements(shop, gateway, credits);
      assert.equal(review.candidateCount, 0);
      assert.equal(review.payouts[0].bankCandidate, null);
      assert.equal(review.payouts[0].bankReviewReason, reason);
    }
    const refund = gatewayCsv("GATEWAY-1,2026-11-25,PKR,REFUND-1,gid://shopify/Order/101,0,30000,0,0,0,-30000");
    assert.equal((await previewPrepaidSettlements(shop, refund, bank)).payouts[0].bankReviewReason, "nonPositiveNet");
    assert.equal(await db.financeBankImport.count({ where: { shop } }), 0);
    assert.equal(await db.financeAllocation.count({ where: { shop } }), 0);
  } finally {
    await db.merchantOrder.deleteMany({ where: { shop: { in: [shop, foreignShop] } } });
    await db.$disconnect();
  }
});
