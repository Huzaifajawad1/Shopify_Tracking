import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { receiveWhatsAppCallback, verifyWhatsAppChallenge, openWhatsAppReply } from "../app/services/whatsapp-webhook.server";

const secret = "fixture-meta-secret";
// Unique per run: a phone number id belongs to one shop and the database is shared with parallel test files.
const phoneId = `${Math.floor(1+Math.random()*8)}${String(Math.floor(Math.random() * 1e14)).padStart(14, "0")}`;
const phone = "923001234567";
const previousId = "wamid.outbound";
const sentAt = "1795740000";

function payload(values: Record<string, unknown>) {
  return { object: "whatsapp_business_account", entry: [{ changes: [{
    field: "messages",
    value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneId }, ...values },
  }] }] };
}

function callback(value: unknown, signingKey = secret) {
  const body = JSON.stringify(value);
  return new Request("https://example.test/webhooks/whatsapp", {
    method: "POST",
    headers: { "X-Hub-Signature-256": `sha256=${createHmac("sha256", signingKey).update(body).digest("hex")}` },
    body,
  });
}

test("WhatsApp callbacks require the Meta challenge token and a matching raw-body signature", async () => {
  const url = new URL("https://example.test/webhooks/whatsapp?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=fixture");
  assert.equal(verifyWhatsAppChallenge(url, "fixture"), "12345");
  assert.equal(verifyWhatsAppChallenge(url, "incorrect"), null);
  assert.equal((await receiveWhatsAppCallback(callback(payload({}), "forged"), secret)).status, 401);
  assert.equal((await receiveWhatsAppCallback(callback(payload({})), secret)).status, 200);
  assert.equal((await receiveWhatsAppCallback(callback(payload({})))).status, 503);
});

test("Shopify support stores authenticated order replies once and keeps delivery evidence scoped and monotonic", {
  skip: !process.env.OPERATIONS_TEST_DATABASE_URL,
}, async () => {
  process.env.DATABASE_URL = process.env.OPERATIONS_TEST_DATABASE_URL;
  process.env.OPERATIONS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const { default: db } = await import("../app/db.server");
  const { whatsappRecipientKey } = await import("../app/services/support.server");
  const { redactCustomerOrders, redactStore } = await import("../app/services/privacy.server");
  const shop = `whatsapp-${randomUUID()}.myshopify.com`;
  const otherShop = `whatsapp-${randomUUID()}.myshopify.com`;
  const foreignPhoneId = `${Math.floor(1+Math.random()*8)}${String(Math.floor(Math.random() * 1e14)).padStart(14, "0")}`;
  const occurredAt = new Date(Number(sentAt) * 1000);
  const status = (state: string) => ({ id: previousId, recipient_id: phone, status: state, timestamp: sentAt });
  const reply = {
    id: "wamid.reply-1", from: phone, type: "text", text: { body: "Yes, please send my parcel." },
    timestamp: sentAt, context: { id: previousId },
  };
  const orderRef = "gid://shopify/Order/987654";
  try {
    await db.storeWorkspace.createMany({ data: [{ shop }, { shop: otherShop }] });
    await db.whatsAppConnection.createMany({ data: [shop, otherShop].map((tenant) => ({
      shop: tenant, phoneNumberId: tenant === shop ? phoneId : foreignPhoneId,
      graphVersion: "v23.0", templateName: "cod_confirm", language: "en", tokenCiphertext: "fixture",
    })) });
    const makeDispatch = async (tenant: string, senderPhoneId: string, prefix: string) => {
      const order = await db.merchantOrder.create({ data: {
        shop: tenant, externalId: orderRef, name: "#1", source: "web", currency: "PKR", totalMinor: 1000n,
        paymentMethod: "COD", paymentStatus: "PENDING", orderDate: occurredAt, sourceUpdatedAt: occurredAt,
      } });
      return db.whatsAppDispatch.create({ data: {
        shop: tenant, orderId: order.id, recipientKey: whatsappRecipientKey(tenant, phone),
        status: prefix, providerMessageId: prefix === "SUBMITTED" ? previousId : null,
        templateName: "cod_confirm", language: "en", actorId: "operator", senderPhoneId,
      } });
    };
    const [dispatch, other] = await Promise.all([
      makeDispatch(shop, phoneId, "SENDING"), makeDispatch(otherShop, foreignPhoneId, "SUBMITTED"),
    ]);
    const notice = payload({ statuses: [status("delivered")], messages: [reply] });
    assert.equal((await receiveWhatsAppCallback(callback(notice), secret)).status, 503);
    await db.whatsAppDispatch.update({ where: { id: dispatch.id }, data: { status: "SUBMITTED", providerMessageId: previousId } });
    const results = await Promise.all([
      receiveWhatsAppCallback(callback(notice), secret), receiveWhatsAppCallback(callback(notice), secret),
    ]);
    assert.deepEqual(results.map((result) => result.status), [200, 200]);
    assert.equal((await receiveWhatsAppCallback(callback(payload({
      statuses: [status("sent"), status("failed")],
      messages: [{ ...reply, id: "wamid.wrong-customer", from: "923001234568" }, { ...reply, id: "wamid.uncorrelated", context: {} }],
    })), secret)).status, 200);
    const saved = await db.whatsAppDispatch.findUniqueOrThrow({ where: { id: dispatch.id }, include: { replies: true } });
    assert.equal(saved.deliveryStatus, "delivered");
    assert.equal(saved.deliveryAt?.getTime(), occurredAt.getTime());
    assert.equal(saved.replies.length, 1);
    assert.equal(openWhatsAppReply(saved.replies[0]), reply.text.body);
    assert.notEqual(saved.replies[0].bodyCiphertext, reply.text.body);
    assert.equal((await db.whatsAppDispatch.findUniqueOrThrow({ where: { id: other.id } })).deliveryStatus, null);
    await redactCustomerOrders(shop, { orders_to_redact: [987654] });
    assert.equal(await db.whatsAppReply.count({ where: { shop } }), 0);
    assert.equal((await receiveWhatsAppCallback(callback(notice), secret)).status, 200);
    assert.equal(await db.whatsAppReply.count({ where: { shop } }), 0);
  } finally {
    await redactStore(shop);
    await redactStore(otherShop);
    await db.$disconnect();
  }
});
