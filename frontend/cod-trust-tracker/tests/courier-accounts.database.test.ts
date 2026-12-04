import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

test("merchant-owned courier connections keep credentials, API addresses and account actions scoped", {
  skip: env.RUN_FINANCE_DB_TEST !== "1",
}, async (context) => {
  const { default: db } = await import("../app/db.server");
  const { addCourierAccount, publicAccountFields, saveAccountSettings, updateCourierAccount } = await import("../app/services/logistics/courier-accounts.server");
  const shop = `courier-connect-${randomUUID()}.myshopify.com`;
  const anotherShop = `courier-connect-${randomUUID()}.myshopify.com`;
  const testAddress = "https://app.sonic.pk/api";
  const testKey = "fixture-sandbox-key";
  const liveKey = "fixture-live-key";
  const calls: { url: string; key: string | null }[] = [];
  context.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    calls.push({ url: String(url), key: new Headers(init.headers).get("authorization") });
    if (String(url).endsWith("GetCityList")) return Response.json([{ name: "Karachi" }]);
    if (calls.at(-1)?.key === "denied-key") return new Response(null, { status: 403 });
    return Response.json({ status: 0, cities: [{ id: 1, name: "Karachi" }] });
  });
  const accountByLabel = (label: string) => db.courierAccount.findFirstOrThrow({ where: { shop, label } });

  try {
    await assert.rejects(addCourierAccount(shop, "TRAX", "Missing key", "api", {}, testAddress), /api key/i);
    await assert.rejects(addCourierAccount(shop, "TRAX", "Wrong URL", "api", { apiKey: testKey }, "https://example.com/api/"), /https address/);
    await assert.rejects(addCourierAccount(shop, "BLUEEX", "Unsupported API", "api", { apiKey: testKey }), /portal and CSV/);
    assert.equal(await db.courierAccount.count({ where: { shop } }), 0);

    await addCourierAccount(shop, "TRAX", "Sandbox", "api", { apiKey: testKey }, testAddress);
    await addCourierAccount(shop, "TRAX", "Production", "api", { apiKey: liveKey });
    const sandbox = await accountByLabel("Sandbox");
    const production = await accountByLabel("Production");
    assert.equal(sandbox.connectionStatus, "CONFIGURED");
    assert.equal(sandbox.directBookingEnabled, false);
    assert.deepEqual(sandbox.settings, { apiBaseUrl: `${testAddress}/` });
    assert.ok(sandbox.tokenCiphertext && !sandbox.tokenCiphertext.includes(testKey));
    const visible = await db.courierAccount.findFirstOrThrow({ where: { shop, id: sandbox.id }, select: publicAccountFields });
    assert.ok(!Object.hasOwn(visible, "tokenCiphertext"));

    await assert.rejects(updateCourierAccount(anotherShop, sandbox.id, "check"), /from this store/);
    await updateCourierAccount(shop, sandbox.id, "check");
    await updateCourierAccount(shop, production.id, "check");
    assert.deepEqual(calls, [
      { url: `${testAddress}/cities`, key: testKey },
      { url: "https://sonic.pk/api/cities", key: liveKey },
    ]);
    assert.equal((await accountByLabel("Sandbox")).connectionStatus, "VERIFIED");

    await saveAccountSettings(shop, sandbox.id, { originCity: "Karachi", apiBaseUrl: "https://sonic.pk/api/" });
    assert.deepEqual((await accountByLabel("Sandbox")).settings, { apiBaseUrl: `${testAddress}/`, originCity: "Karachi" });
    await assert.rejects(updateCourierAccount(shop, sandbox.id, "replace_credentials", { apiKey: liveKey }, ""), /separate courier account/);
    await updateCourierAccount(shop, sandbox.id, "replace_credentials", { apiKey: "denied-key" });
    assert.equal((await accountByLabel("Sandbox")).connectionStatus, "CONFIGURED");
    await assert.rejects(updateCourierAccount(shop, sandbox.id, "check"), /did not authorize/);
    assert.equal((await accountByLabel("Sandbox")).connectionStatus, "ERROR");
    assert.equal(calls.at(-1)?.url, `${testAddress}/cities`);

    await addCourierAccount(shop, "TRAX", "Portal", "manual", {});
    const portal = await accountByLabel("Portal");
    assert.equal(portal.tokenCiphertext, null);
    await updateCourierAccount(shop, portal.id, "replace_credentials", { apiKey: testKey }, testAddress);
    assert.deepEqual((await accountByLabel("Portal")).settings, { apiBaseUrl: `${testAddress}/` });

    await addCourierAccount(shop, "CALL_COURIER", "Public tracking", "api", {});
    const tracking = await accountByLabel("Public tracking");
    assert.match(await updateCourierAccount(shop, tracking.id, "check"), /reachability only/);
    assert.deepEqual(calls.at(-1), { url: "https://cod.callcourier.com.pk/api/CallCourier/GetCityList", key: null });
  } finally {
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
