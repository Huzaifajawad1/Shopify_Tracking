import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptScan, barcodeSearchQuery, cameraErrorMessage, emptyPack, emptyReceive, normalizeBarcode, packReducer, packSummary,
  pickVariantMatch, receiveReducer,
} from "../app/services/barcodes";
import type { PackLine, ReceiveLine, VariantHit } from "../app/services/barcodes";
import { clearBarcodeCache, lookupBarcode } from "../app/services/barcodes.server";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";

const hit = (over: Partial<VariantHit>): VariantHit => ({
  id: "gid://shopify/ProductVariant/1", title: "Default", sku: "SKU-1", barcode: "8901234567890",
  inventoryItemId: "gid://shopify/InventoryItem/11", productTitle: "Tee", ...over,
});

test("normalisation strips scanner control characters and rejects unsafe codes", () => {
  assert.deepEqual(normalizeBarcode(" 8901234567890\r\n"), { code: "8901234567890" });
  assert.ok(normalizeBarcode("").error);
  assert.ok(normalizeBarcode('abc" OR title:*').error);
  assert.ok(normalizeBarcode("x".repeat(65)).error);
  assert.equal(barcodeSearchQuery("AB-1"), 'barcode:"AB-1" OR sku:"AB-1"');
  assert.throws(() => barcodeSearchQuery('a"b'));
});

test("variant matching prefers barcode, falls back to SKU, flags duplicates", () => {
  assert.equal(pickVariantMatch("8901234567890", [hit({})]).status, "found");
  assert.equal(pickVariantMatch("sku-1", [hit({ barcode: null })]).status, "found");
  const byBarcode = pickVariantMatch("X1", [hit({ id: "a", barcode: "X1", sku: "S" }), hit({ id: "b", barcode: null, sku: "X1" })]);
  assert.equal(byBarcode.status === "found" && byBarcode.variant.id, "a");
  assert.equal(pickVariantMatch("X1", [hit({ id: "a", barcode: "X1" }), hit({ id: "b", barcode: "x1" })]).status, "ambiguous");
  const none = pickVariantMatch("999", []);
  assert.equal(none.status === "none" && none.message, "No product with barcode 999 in this store");
});

function fakeAdmin(nodes: unknown[], calls: { n: number; variables?: unknown }): ShopifyGraphqlClient {
  return {
    async graphql(_query, { variables }) {
      calls.n += 1;
      calls.variables = variables;
      return new Response(JSON.stringify({ data: { productVariants: { nodes } } }));
    },
  };
}
const node = { id: "gid://shopify/ProductVariant/1", title: "M", sku: "S1", barcode: "111", inventoryItem: { id: "gid://shopify/InventoryItem/9" }, product: { title: "Tee" } };

test("lookup resolves, caches per shop for the TTL, and reports unknown and invalid codes", async () => {
  clearBarcodeCache();
  const calls = { n: 0, variables: undefined as unknown };
  let clock = 1000;
  const admin = fakeAdmin([node], calls);
  const first = await lookupBarcode(admin, "a.myshopify.com", "111", () => clock);
  assert.equal(first.status, "found");
  assert.deepEqual(calls.variables, { query: 'barcode:"111" OR sku:"111"' });
  await lookupBarcode(admin, "a.myshopify.com", "111", () => clock);
  assert.equal(calls.n, 1);
  await lookupBarcode(admin, "b.myshopify.com", "111", () => clock);
  assert.equal(calls.n, 2);
  clock += 31_000;
  await lookupBarcode(admin, "a.myshopify.com", "111", () => clock);
  assert.equal(calls.n, 3);
  const missing = await lookupBarcode(fakeAdmin([], calls), "a.myshopify.com", "222");
  assert.deepEqual(missing, { status: "none", message: "No product with barcode 222 in this store" });
  const before = calls.n;
  assert.equal((await lookupBarcode(admin, "a.myshopify.com", 'x" OR y')).status, "invalid");
  assert.equal(calls.n, before);
  clearBarcodeCache();
  const dup = await lookupBarcode(fakeAdmin([node, { ...node, id: "gid://shopify/ProductVariant/2" }], calls), "a.myshopify.com", "111");
  assert.equal(dup.status, "ambiguous");
});

const receiveLines: ReceiveLine[] = [
  { id: "l1", itemId: "gid://shopify/InventoryItem/11", sku: "SKU-1", label: "Tee", outstanding: 2 },
  { id: "l2", itemId: "gid://shopify/InventoryItem/12", sku: null, label: "Cap", outstanding: 1 },
];

test("receive by scan accumulates, rejects off-PO items and guards over-receipt", () => {
  const tee = { inventoryItemId: "gid://shopify/InventoryItem/11", sku: "SKU-1" };
  let state = receiveReducer(emptyReceive, { type: "scan", lines: receiveLines, variant: tee });
  state = receiveReducer(state, { type: "scan", lines: receiveLines, variant: tee });
  assert.equal(state.counts.l1, 2);
  state = receiveReducer(state, { type: "scan", lines: receiveLines, variant: tee });
  assert.equal(state.counts.l1, 2);
  assert.equal(state.pendingOver, "l1");
  const confirmed = receiveReducer(state, { type: "confirmOver" });
  assert.equal(confirmed.counts.l1, 2);
  assert.equal(confirmed.surplus.l1, 1);
  assert.equal(receiveReducer(state, { type: "cancelOver" }).pendingOver, null);
  const off = receiveReducer(state, { type: "scan", lines: receiveLines, variant: { inventoryItemId: "gid://shopify/InventoryItem/99", sku: "OTHER" } });
  assert.equal(off.message?.tone, "critical");
  assert.deepEqual(off.counts, { l1: 2 });
  const bySku = receiveReducer(emptyReceive, { type: "scan", lines: receiveLines, variant: { inventoryItemId: null, sku: "sku-1" } });
  assert.equal(bySku.counts.l1, 1);
});

const packLines: PackLine[] = [
  { id: "a", sku: "S1", variantId: "v1", required: 2, title: "Tee" },
  { id: "b", sku: null, variantId: "v2", required: 1, title: "Cap" },
];

test("pack verification shows missing, short, extra and unmatched until everything matches", () => {
  const scan = (state = emptyPack, id = "v1", sku: string | null = "S1") =>
    packReducer(state, { type: "scan", lines: packLines, variant: { id, sku }, code: "c" });
  assert.equal(packSummary(packLines, emptyPack).verified, false);
  let state = scan();
  let summary = packSummary(packLines, state);
  assert.deepEqual(summary.states.map((s) => s.state), ["short", "missing"]);
  state = scan(scan(state, "v2", null));
  summary = packSummary(packLines, state);
  assert.deepEqual(summary.states.map((s) => s.state), ["match", "match"]);
  assert.equal(summary.verified, true);
  const extra = scan(state);
  assert.equal(packSummary(packLines, extra).verified, false);
  assert.equal(packSummary(packLines, extra).extra, 1);
  assert.equal(packSummary(packLines, packReducer(extra, { type: "undo", lineId: "a" })).verified, true);
  const stray = scan(state, "vX", "ZZ");
  assert.deepEqual(packSummary(packLines, stray).unmatched, [["ZZ", 1]]);
  assert.equal(packSummary(packLines, stray).verified, false);
});

test("camera helpers debounce repeats and map permission errors to the fallback", () => {
  assert.equal(acceptScan(null, "A", 0), true);
  assert.equal(acceptScan({ code: "A", at: 0 }, "A", 1000), false);
  assert.equal(acceptScan({ code: "A", at: 0 }, "A", 2000), true);
  assert.equal(acceptScan({ code: "A", at: 0 }, "B", 10), true);
  const denied = Object.assign(new Error("x"), { name: "NotAllowedError" });
  assert.match(cameraErrorMessage(denied), /Use a USB\/Bluetooth scanner or type the code/);
  assert.match(cameraErrorMessage(new Error("boom")), /could not start/);
});
