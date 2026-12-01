import assert from "node:assert/strict";
import test from "node:test";
import {
  correctShopifyInventory,
  inventoryCorrectionError,
  isInventoryItemId,
  readInventoryCorrection,
  readShopifyCatalog,
  readShopifyInventoryItem,
  skuFilter,
} from "../app/services/inventory.server";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";

test("catalog filters treat the SKU as a quoted Shopify search term", () => {
  assert.equal(skuFilter("  "), null);
  assert.equal(skuFilter(' SKU-1" OR title:all '), 'sku:"SKU-1\\" OR title:all"');
  assert.throws(() => skuFilter("a\u0000b"), /120 characters/);
});

test("catalog reads Shopify variants and preserves the next search cursor", async () => {
  const variant = {
    id: "gid://shopify/ProductVariant/9",
    title: "Large",
    sku: "SKU-1",
    inventoryQuantity: 3,
    product: { id: "gid://shopify/Product/8", title: "Fixture product", status: "ACTIVE" },
    inventoryItem: { id: "gid://shopify/InventoryItem/1", tracked: true },
  };
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /query CommerceCatalog/);
      assert.deepEqual(variables, { after: "previous", query: 'sku:"SKU-1"' });
      return new Response(JSON.stringify({
        data: { productVariants: { nodes: [variant], pageInfo: { hasNextPage: true, endCursor: "next" } } },
      }));
    },
  };
  assert.deepEqual(await readShopifyCatalog(admin, "SKU-1", "previous"), { variants: [variant], next: "next" });
});

test("inventory distinguishes zero available units from quantity not provided", async () => {
  const itemId = "gid://shopify/InventoryItem/1";
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /query CommerceInventoryLocations/);
      assert.deepEqual(variables, { id: itemId, after: null });
      return new Response(JSON.stringify({
        data: {
          inventoryItem: {
            id: itemId,
            sku: "SKU-1",
            tracked: true,
            inventoryLevels: {
              nodes: [
                {
                  id: "gid://shopify/InventoryLevel/1",
                  location: { id: "gid://shopify/Location/1", name: "Lahore" },
                  quantities: [{ name: "available", quantity: 0 }, { name: "on_hand", quantity: 3 }],
                },
                {
                  id: "gid://shopify/InventoryLevel/2",
                  location: { id: "gid://shopify/Location/2", name: "Karachi" },
                  quantities: [{ name: "on_hand", quantity: 7 }],
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: "last" },
            },
          },
        },
      }));
    },
  };
  assert.deepEqual(await readShopifyInventoryItem(admin, itemId, null), {
    id: itemId,
    sku: "SKU-1",
    tracked: true,
    locations: [
      { id: "gid://shopify/InventoryLevel/1", locationId: "gid://shopify/Location/1", name: "Lahore", available: 0, onHand: 3 },
      { id: "gid://shopify/InventoryLevel/2", locationId: "gid://shopify/Location/2", name: "Karachi", available: null, onHand: 7 },
    ],
    next: null,
  });
  assert.equal(isInventoryItemId("gid://shopify/Product/1"), false);
});

function stockCorrectionForm() {
  const form = new FormData();
  form.set("operationId", "d84bd65b-62fd-4d66-af43-4c41d4ee3130");
  form.set("itemId", "gid://shopify/InventoryItem/1");
  form.set("locationId", "gid://shopify/Location/2");
  form.set("expected", "5");
  form.set("quantity", "0");
  form.set("confirmed", "yes");
  return form;
}

test("stock corrections require an explicit confirmation and whole non-negative count", () => {
  const form = stockCorrectionForm();
  assert.equal(readInventoryCorrection(form).quantity, 0);
  form.set("quantity", "1.5");
  assert.throws(() => readInventoryCorrection(form), /whole number/);
  form.set("quantity", "2");
  form.delete("confirmed");
  assert.throws(() => readInventoryCorrection(form), /confirm/i);
});

test("Shopify stock writes include CAS, a stable idempotency key and a traceable reference", async () => {
  const correction = readInventoryCorrection(stockCorrectionForm());
  const reference = `gid://merchant-operations/StockCorrection/${correction.operationId}`;
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /@idempotent\(key: \$key\)/);
      assert.deepEqual(variables, {
        key: correction.operationId,
        input: {
          name: "on_hand",
          reason: "correction",
          referenceDocumentUri: reference,
          quantities: [{
            inventoryItemId: correction.itemId, locationId: correction.locationId, quantity: 0, compareQuantity: 5,
          }],
        },
      });
      return new Response(JSON.stringify({
        data: { inventorySetQuantities: { inventoryAdjustmentGroup: { referenceDocumentUri: reference }, userErrors: [] } },
      }));
    },
  };
  assert.deepEqual(await correctShopifyInventory(admin, correction), { applied: true });
});

test("Shopify stale stock responses do not report a successful correction", async () => {
  const admin: ShopifyGraphqlClient = {
    async graphql() {
      return new Response(JSON.stringify({
        data: { inventorySetQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ code: "COMPARE_QUANTITY_STALE" }] } },
      }));
    },
  };
  assert.deepEqual(await correctShopifyInventory(admin, readInventoryCorrection(stockCorrectionForm())), {
    applied: false, code: "COMPARE_QUANTITY_STALE",
  });
  assert.match(inventoryCorrectionError("COMPARE_QUANTITY_STALE"), /changed/);
});
