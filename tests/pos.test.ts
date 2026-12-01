import assert from "node:assert/strict";
import test from "node:test";
import { accountantCsv } from "../app/services/accountant-export.server";
import { buildZip } from "../app/services/zip";
import { normalizeShopifyOrder } from "../app/services/orders-shopify.server";
import {
  channelWhere, classifyChannel, decimalPkr, grossCashMinor, isPosCashOrder, locationWhere, readChannelFilter, readLocationParam, refundDeltaMinor,
} from "../app/services/pos";

const stamp = "2026-12-01T10:00:00Z";
const money = (amount: string) => ({ shopMoney: { amount, currencyCode: "PKR" } });
const order = (extra: object) => normalizeShopifyOrder({
  id: "gid://shopify/Order/1", name: "#1", sourceName: "web", processedAt: stamp, updatedAt: stamp, cancelledAt: null,
  displayFinancialStatus: "PAID", displayFulfillmentStatus: "FULFILLED", paymentGatewayNames: ["cash"], shippingAddress: null,
  currentTotalPriceSet: money("1250.99"), lineItems: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }, ...extra,
}, []);

test("sync parsing reads channel, app, retail location and refunds from Shopify order fixtures", () => {
  const pos = order({ sourceName: "pos", app: { name: "Point of Sale" }, retailLocation: { id: "gid://shopify/Location/9", name: "Mall Road" }, totalRefundedSet: money("100.00") });
  assert.deepEqual([pos.channel, pos.appName, pos.locationId, pos.locationName, pos.refundedMinor], ["POS", "Point of Sale", "gid://shopify/Location/9", "Mall Road", 10000n]);
  const web = order({ sourceName: "web", app: { name: "Online Store" } });
  assert.deepEqual([web.channel, web.locationId, web.refundedMinor], ["ONLINE_STORE", null, null]);
  assert.equal(order({ sourceName: "shopify_draft_order" }).channel, "DRAFT");
  assert.equal(order({ sourceName: "580111", app: { name: "Facebook" } }).channel, "OTHER");
  // A draft POS order completed with "mark as paid" has no retail location: it stays in the unknown bucket.
  assert.equal(order({ sourceName: "pos", retailLocation: null }).locationId, null);
  assert.equal(classifyChannel(null, "Point of Sale"), "POS");
});

test("channel and location filters", () => {
  assert.equal(readChannelFilter(null), "COURIER");
  assert.equal(readChannelFilter("POS"), "POS");
  assert.equal(readChannelFilter("bogus"), null);
  assert.deepEqual(channelWhere("ALL"), {});
  assert.deepEqual(channelWhere("POS"), { channel: "POS" });
  assert.deepEqual(channelWhere("COURIER"), { OR: [{ channel: null }, { channel: { not: "POS" } }] });
  assert.deepEqual(locationWhere(null), {});
  assert.deepEqual(locationWhere("none"), { locationId: null });
  assert.deepEqual(locationWhere("gid://shopify/Location/9"), { locationId: "gid://shopify/Location/9" });
  assert.equal(readLocationParam("x' OR 1=1"), undefined);
  assert.equal(readLocationParam("none"), "none");
  assert.equal(readLocationParam(""), null);
});

test("POS cash needs a sole cash gateway and a fully paid status; unpaid is never treated as paid", () => {
  const base = { channel: "POS", gatewayNames: ["cash"], paymentStatus: "PAID", currency: "PKR" };
  assert.equal(isPosCashOrder(base), true);
  assert.equal(isPosCashOrder({ ...base, paymentStatus: "PENDING" }), false);
  assert.equal(isPosCashOrder({ ...base, paymentStatus: "PARTIALLY_PAID" }), false);
  assert.equal(isPosCashOrder({ ...base, gatewayNames: ["cash", "Shopify Payments"] }), false);
  assert.equal(isPosCashOrder({ ...base, channel: "ONLINE_STORE" }), false);
  assert.equal(isPosCashOrder({ ...base, currency: "USD" }), false);
});

test("refund math is based on gross cash received", () => {
  assert.equal(grossCashMinor(90000n, 10000n), 100000n);
  assert.equal(refundDeltaMinor(100000n, 10000n, 0n), 10000n);
  assert.equal(refundDeltaMinor(100000n, 10000n, 10000n), 0n);
  assert.equal(refundDeltaMinor(100000n, 25000n, 10000n), 15000n);
  assert.equal(refundDeltaMinor(100000n, 999999n, 0n), 100000n);
  assert.equal(refundDeltaMinor(100000n, null, 0n), 0n);
});

test("decimal PKR strings come from minor units and CSV keeps negatives as numbers", () => {
  assert.equal(decimalPkr(125099n), "1250.99");
  assert.equal(decimalPkr(5n), "0.05");
  assert.equal(decimalPkr(0n), "0.00");
  assert.equal(decimalPkr(-1050n), "-10.50");
  assert.equal(decimalPkr(900719925474099350n), "9007199254740993.50");
  assert.equal(accountantCsv([["=cmd", { money: -1050n }, null]]), `"'=cmd","-10.50",""\r\n`);
  assert.ok(buildZip([{ name: "a.csv", data: Buffer.from("x") }]).length > 20);
});
