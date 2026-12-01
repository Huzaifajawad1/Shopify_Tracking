import assert from "node:assert/strict";
import { test } from "node:test";

import { randomUUID } from "node:crypto";

const enabled = process.env.RUN_FINANCE_DB_TEST === "1";
const shop = `locale-${randomUUID()}.myshopify.com`;

test("locale persistence: store default and per-user preference", { skip: !enabled }, async (context) => {
  assert.ok(process.env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { clearStaffLocale, readStaffLocale, saveStaffLocale, saveStoreLocale } = await import("../app/i18n/user-locale.server");
  await db.staffLocalePreference.deleteMany({ where: { shop } });
  await db.storeWorkspace.deleteMany({ where: { shop } });
  context.after(async () => {
    await db.staffLocalePreference.deleteMany({ where: { shop } });
    await db.storeWorkspace.deleteMany({ where: { shop } });
    await db.$disconnect();
  });
  await db.storeWorkspace.create({ data: { shop } });

  assert.deepEqual(await readStaffLocale(shop, "u1"), { locale: "en", storeLocale: "en" });
  await saveStoreLocale(shop, "ur");
  assert.deepEqual(await readStaffLocale(shop, "u1"), { locale: "ur", storeLocale: "ur" });

  await saveStaffLocale(shop, "u1", "roman");
  assert.equal((await readStaffLocale(shop, "u1")).locale, "roman");
  assert.equal((await readStaffLocale(shop, "u2")).locale, "ur", "another user follows the store default");
  assert.equal((await readStaffLocale("other.myshopify.com", "u1")).locale, "en", "scoped to the shop");

  await saveStaffLocale(shop, "u1", "en");
  assert.equal((await readStaffLocale(shop, "u1")).locale, "en");
  assert.equal(await db.staffLocalePreference.count({ where: { shop, userId: "u1" } }), 1, "upsert keeps one row");

  await clearStaffLocale(shop, "u1");
  assert.equal((await readStaffLocale(shop, "u1")).locale, "ur");

  await db.storeWorkspace.update({ where: { shop }, data: { locale: "klingon" } });
  assert.equal((await readStaffLocale(shop, "u1")).locale, "en", "unknown stored values fall back to English");
});

