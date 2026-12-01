import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { storeAdminUrl, workspaceShop } from "../app/services/workspace-switch";

const testDatabase = process.env.OPERATIONS_TEST_DATABASE_URL;

test("store shortcuts always open the validated destination in Shopify admin", () => {
  assert.equal(workspaceShop(" Example-Store.myshopify.com "), "example-store.myshopify.com");
  assert.equal(workspaceShop("example-store.myshopify.com.attacker.test"), null);
  assert.equal(workspaceShop("https://example-store.myshopify.com"), null);
  assert.equal(storeAdminUrl("example-store.myshopify.com", "store-operations"),
    "https://admin.shopify.com/store/example-store/apps/store-operations/app");
  assert.equal(storeAdminUrl("example-store.myshopify.com", "../evil/shim"),
    "https://admin.shopify.com/store/example-store");
  assert.equal(storeAdminUrl("attacker.test", "store-operations"), null);
});

test("a store pair requires both scoped staff identities, consumes its code once, and is revocable", {
  skip: !testDatabase ? "Set OPERATIONS_TEST_DATABASE_URL to a disposable migrated database." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabase!;
  const { default: db } = await import("../app/db.server");
  const { issueWorkspaceCode, listWorkspaceLinks, redeemWorkspaceCode, removeWorkspaceLink } =
    await import("../app/services/workspace-switch.server");
  const { uninstallStore } = await import("../app/services/privacy.server");
  const run = randomUUID().slice(0, 8);
  const source = { shop: `switch-origin-${run}.myshopify.com`, actorId: "10" };
  const destination = { shop: `switch-destination-${run}.myshopify.com`, actorId: "11" };
  const other = { shop: `switch-other-${run}.myshopify.com`, actorId: source.actorId };
  const shops = [source.shop, destination.shop, other.shop];

  try {
    await db.storeWorkspace.createMany({ data: shops.map((shop) => ({ shop })) });
    assert.equal(await issueWorkspaceCode(source, source.shop), null);
    const expired = await issueWorkspaceCode(source, destination.shop);
    assert.ok(expired);
    await db.workspaceSwitchCode.updateMany({ where: { sourceShop: source.shop }, data: { expiresAt: new Date(0) } });
    assert.equal(await redeemWorkspaceCode(destination, expired.code), false);

    const original = await issueWorkspaceCode(source, destination.shop);
    const latest = await issueWorkspaceCode(source, destination.shop);
    assert.ok(original && latest);
    assert.equal(await redeemWorkspaceCode(destination, original.code), false);
    assert.equal(await redeemWorkspaceCode(other, latest.code), false);
    assert.deepEqual(await listWorkspaceLinks(source), []);

    const results = await Promise.all([
      redeemWorkspaceCode(destination, latest.code),
      redeemWorkspaceCode(destination, latest.code),
    ]);
    assert.deepEqual(results.sort(), [false, true]);
    const [entry] = await listWorkspaceLinks(source);
    assert.equal(entry.shop, destination.shop);
    assert.deepEqual(await listWorkspaceLinks(destination), [{ id: entry.id, shop: source.shop }]);
    assert.deepEqual(await listWorkspaceLinks(other), []);
    assert.deepEqual(await listWorkspaceLinks({ shop: destination.shop, actorId: source.actorId }), []);
    assert.equal(await removeWorkspaceLink(other, entry.id), false);
    assert.equal(await removeWorkspaceLink(destination, entry.id), true);
    assert.equal(await redeemWorkspaceCode(destination, latest.code), false);
    assert.deepEqual(await listWorkspaceLinks(source), []);

    const restore = await issueWorkspaceCode(source, destination.shop);
    assert.ok(restore);
    assert.equal(await redeemWorkspaceCode(destination, restore.code), true);
    const stillPending = await issueWorkspaceCode(destination, source.shop);
    assert.ok(stillPending);
    await uninstallStore(source.shop);
    assert.deepEqual(await listWorkspaceLinks(destination), []);
    await db.storeWorkspace.update({ where: { shop: source.shop }, data: { uninstalledAt: null } });
    assert.deepEqual(await listWorkspaceLinks(source), []);
    assert.equal(await redeemWorkspaceCode(source, stillPending.code), false);
  } finally {
    await db.storeWorkspace.deleteMany({ where: { shop: { in: shops } } });
    await db.$disconnect();
  }
});
