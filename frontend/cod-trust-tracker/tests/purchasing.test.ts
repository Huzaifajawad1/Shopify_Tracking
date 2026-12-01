import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { applyReceiptCounts, purchaseLines, purchaseReference } from "../app/services/purchasing";
import { readPurchaseStockingItems, resolvePurchaseItems } from "../app/services/purchasing.server";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";

test("purchase and receipt inputs accept exact counts and reject duplicate lines", () => {
  assert.equal(purchaseReference("  abc-01/2 "), "ABC-01/2");
  assert.throws(() => purchaseReference("ref with spaces"), /reference/);
  const form = new FormData();
  form.append("lineId", "sku-1");
  form.append("quantity", "1");
  assert.deepEqual(purchaseLines(form, false), [{ id: "sku-1", quantity: 1 }]);
  form.append("lineId", "sku-1");
  form.append("quantity", "1");
  assert.throws(() => purchaseLines(form, false), /distinct/);
  const receipt = new FormData();
  receipt.append("lineId", "line_a");
  receipt.append("quantity", "");
  assert.throws(() => purchaseLines(receipt, true), /at least one/);
  receipt.append("lineId", "line_b");
  receipt.append("quantity", "1");
  assert.deepEqual(purchaseLines(receipt, true), [{ id: "line_b", quantity: 1 }]);
});

test("partial receipts preserve outstanding units and reject over-receipts", () => {
  const order = [{ id: "line_a", ordered: 8, received: 0 }, { id: "line_b", ordered: 5, received: 0 }];
  const first = applyReceiptCounts(order, [{ id: "line_a", quantity: 8 }, { id: "line_b", quantity: 3 }]);
  assert.equal(first.status, "PARTIAL");
  assert.equal(first.lines[1]?.received, 3);
  assert.throws(() => applyReceiptCounts(first.lines, [{ id: "line_b", quantity: 3 }]), /exceeds/);
  assert.throws(() => applyReceiptCounts(first.lines, [{ id: "from-other-order", quantity: 2 }]), /does not belong/);
  assert.throws(() => applyReceiptCounts(first.lines, [{ id: "line_b", quantity: -1 }]), /whole unit/);
  const last = applyReceiptCounts(first.lines, [{ id: "line_b", quantity: 2 }]);
  assert.equal(last.status, "RECEIVED");
  assert.equal(last.lines[1]?.received, 5);
});

test("purchase SKUs must resolve to exactly one Shopify item without aliases overlapping", async () => {
  const id = "gid://shopify/InventoryItem/11";
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /PurchaseInventorySKUs/);
      assert.deepEqual(variables, { query: 'sku:"SKU-1"' });
      return new Response(JSON.stringify({ data: {
        inventoryItems: { nodes: [{ id, sku: "SKU-1" }, { id: "gid://shopify/InventoryItem/12", sku: "SKU-10" }], pageInfo: { hasNextPage: false } },
      } }));
    },
  };
  assert.deepEqual(await resolvePurchaseItems(admin, [{ id: "SKU-1", quantity: 2 }]), { lines: [{ id, quantity: 2 }] });
  assert.match((await resolvePurchaseItems(admin, [{ id, quantity: 1 }, { id: "SKU-1", quantity: 3 }])).error ?? "", /only once/);
});

test("purchasing verifies the merchant stocking location and inventory item before persisting", async () => {
  const id = "gid://shopify/InventoryItem/11";
  const locationId = "gid://shopify/Location/2";
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /inventoryLevel\(locationId: \$locationId\)/);
      assert.deepEqual(variables, { ids: [id], locationId });
      return new Response(JSON.stringify({ data: {
        location: { id: locationId, name: "Lahore", isActive: true, isFulfillmentService: false },
        nodes: [{ id, tracked: true, sku: "SKU-1", inventoryLevel: null, variants: { nodes: [] } }],
      } }));
    },
  };
  assert.match((await readPurchaseStockingItems(admin, [id], locationId)).error ?? "", /stocked/);
});

const testDatabase = process.env.OPERATIONS_TEST_DATABASE_URL;
test("PostgreSQL receipts are tenant-scoped and concurrent retries apply only once", { skip: !testDatabase }, async () => {
  process.env.DATABASE_URL = testDatabase;
  const { default: db } = await import("../app/db.server");
  const { addSupplier, cancelPurchaseOrder, createPurchaseOrder, recordPurchaseReceipt } = await import("../app/services/purchasing.server");
  const shop = `purchase-${randomUUID()}.myshopify.com`;
  const otherShop = `purchase-${randomUUID()}.myshopify.com`;
  const where = { shop: { in: [shop, otherShop] } };
  const actor = "fixture-staff";
  const itemId = "gid://shopify/InventoryItem/1";
  const locationId = "gid://shopify/Location/1";
  const admin: ShopifyGraphqlClient = {
    async graphql() {
      return new Response(JSON.stringify({ data: {
        location: { id: locationId, name: "Fixture warehouse", isActive: true, isFulfillmentService: false },
        nodes: [{ id: itemId, tracked: true, sku: "SKU-1", inventoryLevel: { id: "level" }, variants: { nodes: [] } }],
      } }));
    },
  };

  try {
    assert.deepEqual(await addSupplier(shop, "Fixture supplier"), { message: "Supplier added." });
    assert.ok((await addSupplier(shop, "  fixture  supplier ")).error);
    const supplier = await db.supplier.findFirstOrThrow({ where: { shop } });
    const purchase = { supplierId: supplier.id, reference: "PO-1", locationId, lines: [{ id: itemId, quantity: 5 }] };
    assert.ok((await createPurchaseOrder(admin, otherShop, actor, purchase)).error);
    assert.deepEqual(await createPurchaseOrder(admin, shop, actor, purchase), { message: "Purchase order recorded." });
    assert.ok((await createPurchaseOrder(admin, shop, actor, purchase)).error);
    const order = await db.purchaseOrder.findFirstOrThrow({ where: { shop }, include: { lines: true } });
    const lineId = order.lines[0].id;
    const partial = [{ id: lineId, quantity: 2 }];
    assert.ok((await recordPurchaseReceipt(otherShop, actor, order.id, "RCPT-1", partial)).error);
    assert.ok((await cancelPurchaseOrder(otherShop, order.id)).error);
    const concurrent = await Promise.all([
      recordPurchaseReceipt(shop, actor, order.id, "RCPT-1", partial),
      recordPurchaseReceipt(shop, actor, order.id, "RCPT-1", partial),
    ]);
    assert.deepEqual(concurrent.flatMap((result) => "message" in result ? [result.message] : []).sort(), [
      "Physical receipt recorded. Shopify inventory can be reconciled from Inventory.",
      "This purchase receipt is already recorded.",
    ]);
    assert.ok((await recordPurchaseReceipt(shop, actor, order.id, "RCPT-1", [{ id: lineId, quantity: 1 }])).error);
    assert.ok((await recordPurchaseReceipt(shop, actor, order.id, "RCPT-2", [{ id: lineId, quantity: 4 }])).error);
    assert.ok((await cancelPurchaseOrder(shop, order.id)).error);
    assert.ok((await recordPurchaseReceipt(shop, actor, order.id, "RCPT-2", [{ id: lineId, quantity: 3 }])).message);
    const completed = await db.purchaseOrder.findUniqueOrThrow({
      where: { shop_id: { shop, id: order.id } },
      include: { lines: true, receipts: true },
    });
    assert.equal(completed.status, "RECEIVED");
    assert.equal(completed.lines[0].received, 5);
    assert.equal(completed.receipts.length, 2);
  } finally {
    await db.purchaseOrder.deleteMany({ where });
    await db.supplier.deleteMany({ where });
    await db.$disconnect();
  }
});
