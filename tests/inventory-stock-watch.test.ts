import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";
import { stockWatchStatus } from "../app/services/inventory-stock-watch";

const itemId = "gid://shopify/InventoryItem/543";
const locationId = "gid://shopify/Location/212";
const otherLocation = "gid://shopify/Location/213";

test("stock statuses distinguish unavailable counts, sold-out stock and the inclusive low-stock threshold", () => {
  assert.equal(stockWatchStatus(null, 5).label, "Count unavailable");
  assert.equal(stockWatchStatus(-1, 5).label, "Out of stock");
  assert.equal(stockWatchStatus(0, 0).label, "Out of stock");
  assert.equal(stockWatchStatus(5, 5).label, "Low stock");
  assert.equal(stockWatchStatus(6, 5).label, "In stock");
});

test("threshold form requires a Shopify item, location and a bounded whole number", async () => {
  const { readStockWatchForm } = await import("../app/services/inventory-stock-watch.server");
  const form = new FormData();
  form.set("itemId", itemId);
  form.set("locationId", locationId);
  form.set("intent", "save");
  for (const invalid of ["", "2.5", "-1", "2147483648"]) {
    form.set("threshold", invalid);
    assert.throws(() => readStockWatchForm(form), /whole number/);
  }
  form.set("threshold", "0");
  assert.deepEqual(readStockWatchForm(form), { itemId, locationId, intent: "save", threshold: 0 });
  form.set("intent", "remove");
  assert.deepEqual(readStockWatchForm(form), { itemId, locationId, intent: "remove" });
  form.set("locationId", "gid://shopify/Order/212");
  assert.throws(() => readStockWatchForm(form), /valid Shopify item and location/);
});

const testDatabase = process.env.OPERATIONS_TEST_DATABASE_URL;

test("stock watches are per shop and location and use Shopify available counts", {
  skip: !testDatabase ? "Set OPERATIONS_TEST_DATABASE_URL to a disposable migrated database." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabase!;
  const { default: db } = await import("../app/db.server");
  const { saveStockWatch, removeStockWatch, readStockWatchPage } = await import("../app/services/inventory-stock-watch.server");
  const run = randomUUID().slice(0, 8);
  const shop = `stock-${run}.myshopify.com`;
  const otherShop = `other-stock-${run}.myshopify.com`;
  let unavailable = false;
  let inactive = false;
  let queryCalls = 0;
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      queryCalls++;
      assert.match(query, /quantities\(names: \["available"\]\)/);
      if (unavailable) return new Response(null, { status: 503 });
      const levels = Object.keys(variables).length / 2;
      const data = Object.fromEntries(Array.from({ length: levels }, (_, index) => {
        assert.ok(query.includes(`inventoryLevel(locationId: $location${index})`));
        assert.match(String(variables[`item${index}`]), /InventoryItem\/\d+$/);
        const first = variables[`location${index}`] === locationId;
        return [`level${index}`, {
          sku: "FIXTURE-1",
          tracked: true,
          variants: { nodes: [{ title: "Default Title", product: { title: "Fixture Product" } }] },
          inventoryLevel: {
            location: { name: first ? "Karachi" : "Lahore", isActive: !inactive },
            quantities: [{ name: "available", quantity: first ? 2 : 15 }],
          },
        }];
      }));
      return Response.json({ data });
    },
  };
  try {
    await db.storeWorkspace.createMany({ data: [{ shop }, { shop: otherShop }] });
    assert.equal(await saveStockWatch(admin, shop, { itemId, locationId, threshold: 4 }), true);
    assert.equal(await saveStockWatch(admin, shop, { itemId, locationId, threshold: 2 }), true);
    assert.equal(await saveStockWatch(admin, shop, { itemId, locationId: otherLocation, threshold: 5 }), true);
    assert.equal(await saveStockWatch(admin, otherShop, { itemId, locationId, threshold: 1 }), true);
    inactive = true;
    assert.equal(await saveStockWatch(admin, shop, { itemId, locationId, threshold: 900 }), false);
    inactive = false;

    const beforePage = queryCalls;
    const page = await readStockWatchPage(admin, shop, null);
    assert.equal(queryCalls - beforePage, 1);
    assert.equal(page.watches.length, 2);
    const karachi = page.watches.find((watch) => watch.locationId === locationId)!;
    assert.equal(karachi.threshold, 2);
    assert.equal(karachi.available, 2);
    assert.equal(karachi.itemLabel, "Fixture Product · FIXTURE-1");
    assert.equal(stockWatchStatus(karachi.available, karachi.threshold).label, "Low stock");
    assert.equal(page.watches.find((watch) => watch.locationId === otherLocation)?.available, 15);
    assert.equal((await readStockWatchPage(admin, otherShop, null)).watches[0]?.threshold, 1);

    unavailable = true;
    const failedPage = await readStockWatchPage(admin, shop, null);
    assert.equal(failedPage.shopifyUnavailable, true);
    assert.equal(failedPage.watches[0]?.available, null);
    assert.equal(failedPage.watches[0]?.editable, false);
    assert.equal(failedPage.watches[0]?.itemLabel, "Fixture Product · FIXTURE-1");
    await removeStockWatch(otherShop, { itemId, locationId: otherLocation });
    assert.equal(await db.inventoryStockWatch.count({ where: { shop } }), 2);

    await db.storeWorkspace.delete({ where: { shop } });
    assert.equal(await db.inventoryStockWatch.count({ where: { shop } }), 0);
    assert.equal(await db.inventoryStockWatch.count({ where: { shop: otherShop } }), 1);
  } finally {
    await db.storeWorkspace.deleteMany({ where: { shop: { in: [shop, otherShop] } } });
    await db.$disconnect();
  }
});
