import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";

process.env.OPERATIONS_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

import { sendTemplateMessage } from "../app/services/whatsapp-cloud.server";
import { parseWhatsAppCallbacks, receiveWhatsAppCallback } from "../app/services/whatsapp-webhook.server";
import {
  classifyFailure, cleanInterval, cleanStatementLink, inQuietHours, intervalAllowed, isOptOutText, reminderComponents, scheduleDue,
  statusRank, windowKey,
} from "../app/services/whatsapp-reminders";
import { openSecret, sealSecret } from "../app/services/secrets.server";

// Asia/Karachi is UTC+5, so 10:00 PKT is 05:00 UTC.
const pkt = (iso: string) => new Date(`${iso}+05:00`);

test("quiet hours run from 21:00 to 09:00 Asia/Karachi", () => {
  assert.equal(inQuietHours(pkt("2026-12-01T20:59:00")), false);
  assert.equal(inQuietHours(pkt("2026-12-01T21:00:00")), true);
  assert.equal(inQuietHours(pkt("2026-12-02T08:59:00")), true);
  assert.equal(inQuietHours(pkt("2026-12-02T09:00:00")), false);
  assert.equal(inQuietHours(pkt("2026-12-02T00:30:00")), true);
});

test("reminder interval has a 24 hour floor and a default configurable range", () => {
  assert.equal(cleanInterval("23"), null);
  assert.equal(cleanInterval("24"), 24);
  assert.equal(cleanInterval("721"), null);
  assert.equal(cleanInterval("1.5"), null);
  const sent = pkt("2026-12-01T10:00:00");
  assert.equal(intervalAllowed(sent, 72, pkt("2026-12-04T09:59:00")), false);
  assert.equal(intervalAllowed(sent, 72, pkt("2026-12-04T10:00:00")), true);
  assert.equal(intervalAllowed(sent, 1, pkt("2026-12-01T20:00:00")), false, "values below 24 hours are raised to 24");
  assert.equal(intervalAllowed(null, 72), true);
});

test("window keys are stable inside a window and change across windows", () => {
  assert.equal(windowKey("WEEKLY", pkt("2026-12-01T10:00:00")), windowKey("WEEKLY", pkt("2026-12-06T22:00:00")));
  assert.notEqual(windowKey("WEEKLY", pkt("2026-12-06T10:00:00")), windowKey("WEEKLY", pkt("2026-12-07T10:00:00")));
  assert.equal(windowKey("MONTHLY", pkt("2026-12-01T10:00:00")), "month:2026-12");
  assert.equal(windowKey("BULK", pkt("2026-12-01T10:00:00")), "bulk:2026-12-01");
  assert.equal(scheduleDue("WEEKLY", 0, pkt("2026-12-01T10:00:00")), true);
  assert.equal(scheduleDue("WEEKLY", 3, pkt("2026-12-01T10:00:00")), false, "Tuesday is before Thursday");
  assert.equal(scheduleDue("MONTHLY", 5, pkt("2026-12-01T10:00:00")), false);
  assert.equal(scheduleDue("OFF", 0), false);
});

test("opt-out keywords match whole messages only", () => {
  for (const text of ["STOP", " stop. ", "Band karo", "band KRO!", "Unsubscribe"]) assert.equal(isOptOutText(text), true, text);
  for (const text of ["please stop by tomorrow", "ok", "kal ada kar dunga", ""]) assert.equal(isOptOutText(text), false, text);
});

test("template variables carry party, PKR amount and store and drop newlines", () => {
  const [body] = reminderComponents({ partyName: "Ali\nTraders", amountMinor: 1_250_099n, storeName: "demo", statementLink: "https://example.test/s/1" });
  assert.deepEqual(body.parameters.map((item) => item.text), ["Ali Traders", "PKR 12,500.99", "demo", "https://example.test/s/1"]);
  assert.equal(reminderComponents({ partyName: "A", amountMinor: 100n, storeName: "s" })[0].parameters.length, 3);
  assert.equal(cleanStatementLink("http://example.test"), null);
  assert.equal(cleanStatementLink("https://user:pw@example.test"), null);
});

test("Graph error codes map to explicit reasons", () => {
  assert.equal(classifyFailure(132001), "TEMPLATE_NOT_APPROVED");
  assert.equal(classifyFailure(132015), "TEMPLATE_NOT_APPROVED");
  assert.equal(classifyFailure(131026), "NUMBER_INVALID");
  assert.equal(classifyFailure(131047), "WINDOW_24H");
  assert.equal(classifyFailure(130429), "RATE_LIMIT");
  assert.equal(classifyFailure(null, 429), "RATE_LIMIT");
  assert.equal(classifyFailure(190), "PERMISSION");
  assert.equal(classifyFailure(10), "PERMISSION");
  assert.equal(classifyFailure(null, 403), "PERMISSION");
  assert.equal(classifyFailure(999999), "OTHER");
  assert.ok(statusRank.READ > statusRank.DELIVERED && statusRank.DELIVERED > statusRank.SENT && statusRank.SENT > statusRank.SUBMITTED);
});

const setup = { phoneNumberId: "438007658873310", graphVersion: "v23.0", templateName: "khata_reminder", language: "en", recipient: "923001234567", components: [] as unknown[] };
const token = "EAAB-super-secret-token-value";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test("Cloud API send posts the documented template body and never echoes the token", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const ok = await sendTemplateMessage({ ...setup, accessToken: token, components: reminderComponents({ partyName: "Ali", amountMinor: 500_000n, storeName: "demo" }) }, async (url, init) => {
    seen = { url: String(url), init: init ?? {} };
    return json({ messages: [{ id: "wamid.ABC123" }] });
  });
  assert.deepEqual(ok, { status: "SUBMITTED", providerMessageId: "wamid.ABC123" });
  assert.equal(seen!.url, "https://graph.facebook.com/v23.0/438007658873310/messages");
  assert.equal(seen!.init.redirect, "error");
  assert.ok(seen!.init.signal);
  const body = JSON.parse(String(seen!.init.body));
  assert.equal(body.type, "template");
  assert.equal(body.to, "923001234567");
  assert.equal(body.template.name, "khata_reminder");
  assert.equal(body.template.language.code, "en");
  assert.equal(body.template.components[0].parameters[1].text, "PKR 5,000");

  // The provider echoes the token in its error text; none of it may reach the result.
  const rejected = await sendTemplateMessage({ ...setup, accessToken: token }, async () =>
    json({ error: { code: 132001, message: `Bearer ${token} template missing`, error_data: { details: token } } }, 400));
  assert.deepEqual(rejected.status === "REJECTED" && [rejected.reason, rejected.code], ["TEMPLATE_NOT_APPROVED", "132001"]);
  assert.ok(!JSON.stringify(rejected).includes(token));

  const limited = await sendTemplateMessage({ ...setup, accessToken: token }, async () => json({ error: { code: 130429 } }, 429));
  assert.equal(limited.status === "REJECTED" && limited.reason, "RATE_LIMIT");
  const expired = await sendTemplateMessage({ ...setup, accessToken: token }, async () => json({ error: { code: 190 } }, 401));
  assert.equal(expired.status === "REJECTED" && expired.reason, "PERMISSION");
  assert.equal((await sendTemplateMessage({ ...setup, accessToken: token }, async () => json({}, 503))).status, "UNKNOWN");
  assert.equal((await sendTemplateMessage({ ...setup, accessToken: token }, async () => { throw new Error(`timeout ${token}`); })).status, "UNKNOWN");
  assert.equal((await sendTemplateMessage({ ...setup, accessToken: token }, async () => json({ messages: [{ id: "not-a-wamid" }] }))).status, "UNKNOWN");
  const huge = await sendTemplateMessage({ ...setup, accessToken: token }, async () => new Response("x".repeat(200_000), { status: 400 }));
  assert.equal(huge.status === "REJECTED" && huge.reason, "OTHER");
  await assert.rejects(sendTemplateMessage({ ...setup, accessToken: token, recipient: "0300 123" }, async () => json({})), (error: Error) => !error.message.includes(token));
});

test("saved numbers are bound to shop and party", () => {
  const context = (shop: string, party: string) => JSON.stringify(["ledger-party-phone", shop, party]);
  const sealed = sealSecret("923001234567", context("a.myshopify.com", "p1"));
  assert.ok(!sealed.includes("923001234567"));
  assert.equal(openSecret(sealed, context("a.myshopify.com", "p1")), "923001234567");
  assert.throws(() => openSecret(sealed, context("b.myshopify.com", "p1")));
  assert.throws(() => openSecret(sealed, context("a.myshopify.com", "p2")));
});

const secret = "fixture-meta-secret";
const phoneId = "438007658873310";
const body = (statuses: unknown[], messages: unknown[] = []) => ({ object: "whatsapp_business_account", entry: [{ changes: [{
  field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneId }, statuses, messages },
}] }] });
const signed = (value: unknown, key = secret) => {
  const raw = JSON.stringify(value);
  return new Request("https://example.test/webhooks/whatsapp", { method: "POST", headers: { "X-Hub-Signature-256": `sha256=${createHmac("sha256", key).update(raw).digest("hex")}` }, body: raw });
};

test("status webhooks need a valid X-Hub-Signature-256 over the raw body", async () => {
  const payload = body([]);
  assert.equal((await receiveWhatsAppCallback(signed(payload, "wrong"), secret)).status, 401);
  assert.equal((await receiveWhatsAppCallback(new Request("https://example.test/w", { method: "POST", body: JSON.stringify(payload) }), secret)).status, 401);
  assert.equal((await receiveWhatsAppCallback(signed(payload), secret)).status, 200);
});

test("callbacks parse failure codes and opt-out messages with or without a context id", () => {
  const events = parseWhatsAppCallbacks(body(
    [{ id: "wamid.out1", recipient_id: "923001234567", status: "failed", timestamp: "1795740000", errors: [{ code: 131026, title: "x" }] }],
    [
      { id: "wamid.in1", from: "923001234567", type: "text", text: { body: "STOP" }, timestamp: "1795740000" },
      { id: "wamid.in2", from: "923001234567", type: "text", text: { body: "see you soon" }, timestamp: "1795740000" },
    ],
  ));
  assert.deepEqual(events.map((event) => event.kind), ["delivery", "optout"]);
  const delivery = events[0];
  assert.equal(delivery.kind === "delivery" && delivery.errorCode, 131026);
});
