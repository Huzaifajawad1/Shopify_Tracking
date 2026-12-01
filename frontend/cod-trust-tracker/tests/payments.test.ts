import assert from "node:assert/strict";
import test from "node:test";
import { readOrderPayments, summarizeTransactions } from "../app/services/channel-payments.server";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";

const transaction = (id: number, kind: string, status: string, amount: string, currencyCode = "PKR") => ({
  id: `gid://shopify/OrderTransaction/${id}`,
  kind, status, formattedGateway: "Fixture provider", gateway: "digital_gateway",
  manualPaymentGateway: false, test: false, createdAt: "2026-11-27T10:00:00Z", processedAt: null, parentTransaction: null,
  amountSet: { presentmentMoney: { amount, currencyCode } },
});

test("Shopify payment totals use exact currency amounts and do not count pending, manual, or test activity", () => {
  const refund = {
    ...transaction(4, "REFUND", "SUCCESS", "-15.25"),
    parentTransaction: { id: "gid://shopify/OrderTransaction/2" },
  };
  const report = summarizeTransactions([
    transaction(1, "AUTHORIZATION", "SUCCESS", "100"),
    transaction(2, "CAPTURE", "SUCCESS", "100"),
    transaction(3, "SALE", "SUCCESS", "5.2", "USD"),
    refund,
    transaction(5, "REFUND", "AWAITING_RESPONSE", "20"),
    transaction(6, "SALE", "FAILURE", "60"),
    { ...transaction(7, "SALE", "SUCCESS", "50"), manualPaymentGateway: true },
    { ...transaction(8, "SALE", "SUCCESS", "11"), test: true },
    refund,
  ]);
  assert.deepEqual(report.totals, [
    { currency: "PKR", captured: "PKR 100.00", refunded: "PKR 15.25", net: "PKR 84.75" },
    { currency: "USD", captured: "USD 5.20", refunded: "USD 0.00", net: "USD 5.20" },
  ]);
  assert.deepEqual(report.transactions.map(({ state }) => state), [
    "Authorized", "Captured", "Captured", "Refunded", "Pending", "Failed", "Captured", "Captured",
  ]);
  assert.equal(report.transactions[3].parentId, "gid://shopify/OrderTransaction/2");
  assert.equal(report.transactions[6].exclusion, "Manual payment");
});

test("payment evidence requests Shopify transaction metadata and marks truncated activity", async () => {
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /transactionsCount \{ count \}/);
      assert.doesNotMatch(query, /receiptJson|accountNumber|paymentDetails/);
      assert.deepEqual(variables, { id: "gid://shopify/Order/1" });
      return new Response(JSON.stringify({ data: { order: {
        id: "gid://shopify/Order/1", name: "#10", displayFinancialStatus: "PAID",
        transactionsCount: { count: 101 },
        transactions: [transaction(1, "SALE", "SUCCESS", "75.00")],
      } } }));
    },
  };
  const report = await readOrderPayments(admin, "1");
  assert.equal(report?.financialStatus, "PAID");
  assert.equal(report?.truncated, true);
  assert.equal(report?.transactions[0].id, "gid://shopify/OrderTransaction/1");
});
