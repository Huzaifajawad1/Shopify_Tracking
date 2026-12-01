import assert from "node:assert/strict";
import test from "node:test";
import { pakistanReportPeriod } from "../app/services/report-period";
import { openSecret, protectedReference, sealSecret } from "../app/services/secrets.server";
import { maxShopifyJobAttempts, orderFromWebhook, retryDelayMs, toShopifyOrderGid } from "../app/services/shopify-event";
import { shopifyPricingUrl } from "../app/services/shopify-pricing";
import { hasStorePermission, isAssignableRole } from "../app/services/store-roles";
import { submitWhatsAppTemplate, whatsappRecipient } from "../app/services/whatsapp";

test("Shopify store roles protect financial and owner actions", () => {
  assert.equal(hasStorePermission("OWNER", "owner"), true);
  assert.equal(hasStorePermission("WAREHOUSE", "warehouse"), true);
  assert.equal(hasStorePermission("WAREHOUSE", "finance"), false);
  assert.equal(hasStorePermission("FINANCE", "operations"), false);
  assert.equal(hasStorePermission("PENDING", "view"), false);
  assert.equal(isAssignableRole("OWNER"), false);
  assert.equal(isAssignableRole("SUPPORT"), true);
});

test("sealed tokens authenticate both ciphertext and shop binding", () => {
  process.env.OPERATIONS_ENCRYPTION_KEY = Buffer.alloc(32, 29).toString("base64");
  const sealed = sealSecret("fixture-token", "first-shop");
  assert.equal(openSecret(sealed, "first-shop"), "fixture-token");
  assert.notEqual(sealed, sealSecret("fixture-token", "first-shop"));
  assert.throws(() => openSecret(sealed, "other-shop"));
  assert.throws(() => openSecret(sealed.replace(/^v1/, "v2"), "first-shop"));
  const [version, iv, tag, ciphertext] = sealed.split(".");
  const tamper = ciphertext.replace(/^./, ciphertext.startsWith("A") ? "B" : "A");
  assert.throws(() => openSecret([version, iv, tag, tamper].join("."), "first-shop"));
  assert.notEqual(protectedReference("same", "first-shop"), protectedReference("same", "other-shop"));
});

test("webhook dispatch uses only exact Shopify order resource IDs", () => {
  assert.equal(orderFromWebhook("ORDERS_PAID", { admin_graphql_api_id: "gid://shopify/Order/123" }), "gid://shopify/Order/123");
  assert.equal(orderFromWebhook("FULFILLMENTS_UPDATE", { id: 66, order_id: 123 }), "gid://shopify/Order/123");
  assert.equal(orderFromWebhook("ORDERS_CREATE", { admin_graphql_api_id: "gid://shopify/Customer/123" }), null);
  assert.equal(orderFromWebhook("SHOP_REDACT", { id: 55 }), null);
  assert.equal(toShopifyOrderGid(Number.MAX_SAFE_INTEGER + 9), null);
  assert.equal(retryDelayMs(1), 30_000);
  assert.ok(retryDelayMs(maxShopifyJobAttempts) <= 15 * 60_000);
});

test("reports filter complete Pakistan days and validate calendar dates", () => {
  const period = pakistanReportPeriod("2026-02-01", "2026-02-28")!;
  assert.equal(period.date.gte.toISOString(), "2026-01-31T19:00:00.000Z");
  assert.equal(period.date.lt.toISOString(), "2026-02-28T19:00:00.000Z");
  assert.equal(pakistanReportPeriod("2026-02-29", "2026-03-01"), null);
  assert.equal(pakistanReportPeriod("2026-08-01", "2026-01-01"), null);
});

test("Shopify app pricing links use the configured native plan route", () => {
  assert.equal(shopifyPricingUrl("fixture.myshopify.com", "fixture-app"), "https://admin.shopify.com/store/fixture/charges/fixture-app/pricing_plans");
  assert.equal(shopifyPricingUrl("fixture.myshopify.com.example", "fixture-app"), null);
  assert.equal(shopifyPricingUrl("fixture.myshopify.com", "../../"), null);
});

test("WhatsApp templates are submitted once through Meta and ambiguous replies are not marked accepted", async () => {
  assert.equal(whatsappRecipient("0300 123 4567"), "923001234567");
  assert.equal(whatsappRecipient("+92 (300) 123-4567"), "923001234567");
  assert.equal(whatsappRecipient("0300X123456"), null);
  const request = {
    recipient: "923001234567", accessToken: "fixture-token", phoneNumberId: "123456789",
    graphVersion: "v24.0", templateName: "order_confirmation", language: "en", orderName: "#1001",
  };
  const success = await submitWhatsAppTemplate(request, async (input, init) => {
    assert.equal(input, "https://graph.facebook.com/v24.0/123456789/messages");
    assert.equal(init?.redirect, "error");
    assert.equal(JSON.parse(String(init?.body)).template.components[0].parameters[0].text, "#1001");
    return Response.json({ messages: [{ id: "wamid.fixture" }] });
  });
  assert.deepEqual(success, { status: "SUBMITTED", providerMessageId: "wamid.fixture" });
  assert.equal((await submitWhatsAppTemplate(request, async () => new Response(null, { status: 400 }))).status, "REJECTED");
  assert.equal((await submitWhatsAppTemplate(request, async () => { throw new Error("fixture timeout"); })).status, "UNKNOWN");
});
