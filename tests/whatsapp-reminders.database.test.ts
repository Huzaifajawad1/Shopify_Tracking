import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";
const secret = "fixture-meta-secret";
const token = "EAAB-database-test-token-value";
// Unique per run: a phone number id belongs to one shop, and other test files running in parallel connect their own.
const phoneId = `${Math.floor(1+Math.random()*8)}${String(Math.floor(Math.random() * 1e14)).padStart(14, "0")}`;
const pkt = (iso: string) => new Date(`${iso}+05:00`);
const day = 86_400_000;

test("Cloud API reminders honour consent, interval, windows, quiet hours, webhooks and opt-out", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const ledger = await import("../app/services/ledger/ledger.server");
  const reminders = await import("../app/services/ledger/reminders.server");
  const { saveWhatsAppSetup } = await import("../app/services/support.server");
  const { openSecret } = await import("../app/services/secrets.server");
  const { receiveWhatsAppCallback } = await import("../app/services/whatsapp-webhook.server");
  const { redactStore } = await import("../app/services/privacy.server");
  const suffix = randomUUID();
  const shop = `wa-rem-${suffix}.myshopify.com`;
  const other = `wa-rem-other-${suffix}.myshopify.com`;
  const actor = { shop, actorId: "staff-1" };
  const tokenSecrets: string[] = [];
  const calls: { body: { to: string; template: { name: string; components: { parameters: { text: string }[] }[] } }; auth: string }[] = [];
  let nextReply: () => Response = () => new Response(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }] }), { status: 200 });
  const fetcher: typeof fetch = async (_url, init) => {
    calls.push({ body: JSON.parse(String(init?.body)), auth: String((init?.headers as Record<string, string>).Authorization) });
    return nextReply();
  };
  const ok = () => new Response(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }] }), { status: 200 });
  let sequence = 0;
  const mkParty = async (tenant: string, name: string, phone: string, optIn = true) => {
    const party = await ledger.createParty({ shop: tenant, actorId: "staff-1" }, {
      kind: "CUSTOMER", displayName: name, phone, whatsappOptIn: optIn, supplierId: "", creditLimitMinor: null, notes: "",
    });
    await ledger.recordEntry({ shop: tenant, actorId: "staff-1" }, {
      partyId: party.id, direction: "GAVE", amountMinor: 1_000_000n, occurredOn: "2026-10-01", method: "CASH", reference: "", dueOn: "2026-10-15",
      note: "", nonce: `form:${randomUUID()}-${sequence++}`, cashAccount: null,
    });
    return party;
  };
  const post = (statuses: unknown[], messages: unknown[] = [], senderPhone = phoneId) => {
    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{
      field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: senderPhone }, statuses, messages },
    }] }] });
    return receiveWhatsAppCallback(new Request("https://example.test/w", {
      method: "POST", headers: { "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}` }, body: raw,
    }), secret);
  };
  const stamp = String(Math.floor(Date.now() / 1000));
  const status = (id: string, state: string, recipient: string, errors?: unknown[]) => ({ id, status: state, recipient_id: recipient, timestamp: stamp, ...(errors ? { errors } : {}) });
  // 10:00 Pakistan time, N days after today: always outside quiet hours and past any real-clock reminder.
  const base = new Date();
  const at = (days: number, hour = 10) => {
    const date = new Date(base.getTime() + days * day + 5 * 3_600_000);
    return pkt(`${date.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00`);
  };
  const A = "03001234561"; const B = "03001234562"; const C = "03001234563"; const D = "03001234564"; const E = "03001234565";
  const wa = (number: string) => `92${number.slice(1)}`;

  try {
    await db.storeWorkspace.createMany({ data: [{ shop }, { shop: other }] });
    assert.ok(await saveWhatsAppSetup(shop, { phoneNumberId: phoneId, graphVersion: "v23.0", templateName: "cod_confirm", language: "en", usesOrderName: true, accessToken: token }));
    const row = await db.whatsAppConnection.findUniqueOrThrow({ where: { shop } });
    tokenSecrets.push(row.tokenCiphertext);

    const pa = await mkParty(shop, "Party A", A);
    const pb = await mkParty(shop, "Party B", B);
    const pc = await mkParty(shop, "Party C", C);
    const pd = await mkParty(shop, "Party D", D);
    const noConsent = await mkParty(shop, "No consent", E, false);
    const foreign = await mkParty(other, "Foreign", A);

    // Cloud API stays off until the merchant enables it with a template; tap-to-send keeps working.
    await assert.rejects(reminders.sendManualReminder(actor, pa.id, A, false, { fetcher }), /not enabled/);
    await assert.rejects(reminders.saveReminderSettings(actor, { enabled: true, templateName: "Bad Name", language: "en", intervalHours: "72", schedule: "OFF", scheduleDay: "0", statementLink: "" }), /template name/);
    await assert.rejects(reminders.saveReminderSettings(actor, { enabled: true, templateName: "khata_reminder", language: "en", intervalHours: "12", schedule: "OFF", scheduleDay: "0", statementLink: "" }), /24 and 720/);
    await assert.rejects(reminders.saveReminderSettings({ shop: other, actorId: "x" }, { enabled: true, templateName: "khata_reminder", language: "en", intervalHours: "72", schedule: "OFF", scheduleDay: "0", statementLink: "" }), /Connect WhatsApp/);
    await reminders.saveReminderSettings(actor, { enabled: true, templateName: "khata_reminder", language: "en", intervalHours: "72", schedule: "OFF", scheduleDay: "0", statementLink: "" });

    // Consent, number match and saving the number.
    const refused = await reminders.sendCloudReminder({ actor, partyId: noConsent.id, trigger: "MANUAL", windowKey: "manual:t", phone: E, fetcher });
    assert.deepEqual(refused.status === "SKIPPED" && refused.code, "NO_CONSENT");
    const mismatch = await reminders.sendCloudReminder({ actor, partyId: pa.id, trigger: "MANUAL", windowKey: "manual:t", phone: "03009999999", fetcher });
    assert.deepEqual(mismatch.status === "SKIPPED" && mismatch.code, "NUMBER_MISMATCH");
    assert.equal(calls.length, 0);
    nextReply = ok;
    const sent = await reminders.sendManualReminder(actor, pa.id, A, true, { fetcher, now: at(0) });
    assert.equal(sent.status, "SUBMITTED");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.to, wa(A));
    assert.equal(calls[0].body.template.name, "khata_reminder");
    assert.deepEqual(calls[0].body.template.components[0].parameters.map((item: { text: string }) => item.text), ["Party A", "PKR 10,000", `wa-rem-${suffix}`]);
    assert.ok(calls[0].auth.endsWith(token));
    const saved = await db.ledgerPartyPhone.findUniqueOrThrow({ where: { shop_partyId: { shop, partyId: pa.id } } });
    assert.ok(!saved.ciphertext.includes(wa(A)) && !saved.ciphertext.includes(A));
    // Bound to shop and party: the same ciphertext cannot be moved to another party or shop.
    assert.equal(openSecret(saved.ciphertext, reminders.partyPhoneContext(shop, pa.id)), wa(A));
    assert.throws(() => openSecret(saved.ciphertext, reminders.partyPhoneContext(shop, pb.id)));
    assert.throws(() => openSecret(saved.ciphertext, reminders.partyPhoneContext(other, pa.id)));
    const record = await db.ledgerReminder.findFirstOrThrow({ where: { shop, partyId: pa.id } });
    assert.equal(record.channel, "WHATSAPP_CLOUD");
    const send = await db.whatsAppReminderSend.findFirstOrThrow({ where: { shop, partyId: pa.id } });
    assert.equal(send.status, "SUBMITTED");
    assert.equal(send.reminderId, record.id);
    assert.ok(send.providerMessageId?.startsWith("wamid."));
    assert.ok(!JSON.stringify(send, (_key, value) => (typeof value === "bigint" ? value.toString() : value)).includes(token));

    // A second reminder inside the interval is refused, with no call to Meta.
    await assert.rejects(reminders.sendManualReminder(actor, pa.id, A, false, { fetcher, now: at(1) }), /less than 72 hours/);
    assert.equal(calls.length, 1);

    // Status webhooks: monotonic, idempotent, unknown ids ignored, store scoped.
    const id = send.providerMessageId!;
    assert.equal((await post([status(id, "delivered", wa(A))])).status, 200);
    assert.equal((await post([status(id, "delivered", wa(A))])).status, 200);
    assert.equal((await post([status(id, "sent", wa(A))])).status, 200);
    assert.equal((await db.whatsAppReminderSend.findUniqueOrThrow({ where: { id: send.id } })).status, "DELIVERED");
    assert.equal((await post([status(id, "read", wa(A))])).status, 200);
    assert.equal((await post([status(id, "delivered", wa(A))])).status, 200);
    assert.equal((await db.whatsAppReminderSend.findUniqueOrThrow({ where: { id: send.id } })).status, "READ");
    assert.equal((await post([status(id, "failed", wa(A), [{ code: 131026 }])])).status, 200);
    assert.equal((await db.whatsAppReminderSend.findUniqueOrThrow({ where: { id: send.id } })).status, "READ", "failure after read is ignored");
    assert.equal((await post([status("wamid.unknown-id", "delivered", wa(A))])).status, 200);
    assert.equal((await post([status(id, "delivered", wa(B))])).status, 200, "wrong recipient is ignored");
    assert.equal((await post([status(id, "failed", wa(A))], [], "999888777666")).status, 200, "unknown sender is ignored");

    // Bulk: only parties with a saved number are eligible; overdue ageing drives the preview.
    await reminders.savePartyPhone(actor, pb.id, B);
    await reminders.savePartyPhone(actor, pc.id, C);
    const preview = await reminders.overdueCandidates(shop, at(4));
    const byName = new Map(preview.map((row) => [row.name, row]));
    assert.equal(byName.get("Party A")?.blocker, null, "interval passed after 4 days");
    assert.equal(byName.get("Party B")?.blocker, null);
    assert.equal(byName.get("Party D")?.blocker, "NO_SAVED_NUMBER");
    assert.ok(!byName.has("No consent"));
    assert.equal(byName.get("Party A")!.overdueMinor, 1_000_000n);
    const early = new Map((await reminders.overdueCandidates(shop, at(1))).map((row) => [row.name, row]));
    assert.equal(early.get("Party A")?.blocker, "INTERVAL");
    assert.equal(early.get("Party A")?.nextEligibleAt instanceof Date, true);

    calls.length = 0;
    const bulk = await reminders.sendBulkReminders(actor, [pa.id, pb.id, pd.id, noConsent.id, foreign.id], { now: at(4), fetcher });
    assert.deepEqual([bulk.submitted, bulk.failed], [2, 0]);
    assert.equal(calls.length, 2);
    // The same window again: nothing is sent twice.
    const dup = await db.whatsAppReminderSend.findFirstOrThrow({ where: { shop, partyId: pb.id, trigger: "BULK" } });
    const sameWindow = await reminders.sendCloudReminder({ actor, partyId: pb.id, trigger: "BULK", windowKey: dup.windowKey, now: at(4), fetcher });
    assert.deepEqual(sameWindow.status === "SKIPPED" && sameWindow.code, "ALREADY_IN_WINDOW");
    assert.equal(calls.length, 2);

    // A failed delivery for B is recorded with its reason and does not consume the interval.
    await post([status(dup.providerMessageId!, "failed", wa(B), [{ code: 131026 }])]);
    const failed = await db.whatsAppReminderSend.findUniqueOrThrow({ where: { id: dup.id } });
    assert.deepEqual([failed.status, failed.failureReason, failed.failureCode, failed.reminderId], ["FAILED", "NUMBER_INVALID", "131026", null]);
    assert.equal(await db.ledgerReminder.count({ where: { id: dup.reminderId! } }), 0);
    const history = await reminders.loadReminderHistory(shop);
    assert.ok(history.some((row) => row.status === "FAILED" && row.failureDetail?.includes("could not deliver")));

    // Concurrent sends in one window reach Meta once.
    calls.length = 0;
    const race = await Promise.all([1, 2, 3].map(() => reminders.sendCloudReminder({ actor, partyId: pc.id, trigger: "MANUAL", windowKey: "manual:race", now: at(6), fetcher })));
    // pc already got a bulk reminder? No: it had no earlier reminder and was not part of the bulk selection.
    assert.equal(race.filter((item) => item.status === "SUBMITTED").length, 1);
    assert.equal(calls.length, 1);

    // Meta rejections become explicit reasons and are retryable manually; the token is never stored in them.
    nextReply = () => new Response(JSON.stringify({ error: { code: 132001, message: `Bearer ${token}` } }), { status: 400 });
    await reminders.savePartyPhone(actor, pd.id, D);
    const rejected = await reminders.sendCloudReminder({ actor, partyId: pd.id, trigger: "MANUAL", windowKey: "manual:d", now: at(6), fetcher });
    assert.deepEqual(rejected.status === "REJECTED" && rejected.reason, "TEMPLATE_NOT_APPROVED");
    assert.equal(await db.ledgerReminder.count({ where: { shop, partyId: pd.id } }), 0);
    const rejectedRow = await db.whatsAppReminderSend.findFirstOrThrow({ where: { shop, partyId: pd.id } });
    assert.ok(!JSON.stringify(rejectedRow, (_key, value) => (typeof value === "bigint" ? value.toString() : value)).includes(token));
    nextReply = ok;
    const retry = await reminders.sendCloudReminder({ actor, partyId: pd.id, trigger: "MANUAL", windowKey: "manual:d", now: at(6), fetcher });
    assert.equal(retry.status, "SUBMITTED");
    assert.equal(await db.whatsAppReminderSend.count({ where: { shop, partyId: pd.id } }), 1);

    // Opt-out message suppresses the number, withdraws consent and erases the saved number.
    assert.equal((await post([], [{ id: "wamid.stop-1", from: wa(A), type: "text", text: { body: "STOP" }, timestamp: stamp }])).status, 200);
    assert.equal((await db.ledgerParty.findUniqueOrThrow({ where: { shop_id: { shop, id: pa.id } } })).whatsappOptIn, false);
    assert.equal(await db.ledgerPartyPhone.count({ where: { shop, partyId: pa.id } }), 0);
    assert.equal(await db.whatsAppSuppression.count({ where: { shop } }), 1);
    assert.equal(await db.whatsAppSuppression.count({ where: { shop: other } }), 0);
    calls.length = 0;
    const blocked = await reminders.sendCloudReminder({ actor, partyId: pa.id, trigger: "MANUAL", windowKey: "manual:late", phone: A, now: at(30), fetcher });
    assert.equal(blocked.status, "SKIPPED");
    // Even if consent were recorded again, the suppression holds.
    await ledger.updateParty(actor, pa.id, { phone: A, whatsappOptIn: true, creditLimitMinor: null, notes: "" });
    const stillBlocked = await reminders.sendCloudReminder({ actor, partyId: pa.id, trigger: "MANUAL", windowKey: "manual:late2", phone: A, now: at(30), fetcher });
    assert.deepEqual(stillBlocked.status === "SKIPPED" && stillBlocked.code, "SUPPRESSED");
    assert.equal(calls.length, 0);

    // Scheduled sweep waits in quiet hours, then sends once per window.
    const pe = await mkParty(other, "Scheduled", E);
    const otherActor = { shop: other, actorId: "staff-9" };
    assert.ok(await saveWhatsAppSetup(other, { phoneNumberId: `8${String(Math.floor(Math.random() * 1e11)).padStart(11, "0")}`, graphVersion: "v23.0", templateName: "cod", language: "en", usesOrderName: true, accessToken: "other-shop-token-value" }));
    assert.throws(() => openSecret(tokenSecrets[0], reminders.tokenContext(other)), "a token sealed for one shop does not open for another");
    await reminders.saveReminderSettings(otherActor, { enabled: true, templateName: "khata_reminder", language: "en", intervalHours: "24", schedule: "WEEKLY", scheduleDay: "0", statementLink: "" });
    await reminders.savePartyPhone(otherActor, pe.id, E);
    calls.length = 0;
    assert.equal((await reminders.whatsappReminderSweep(at(8, 22), fetcher, { shops: [shop, other] })).shops, 0);
    assert.equal((await reminders.whatsappReminderSweep(at(8, 3), fetcher, { shops: [shop, other] })).shops, 0);
    assert.equal(calls.length, 0, "quiet hours wait");
    const direct = await reminders.sendCloudReminder({ actor: otherActor, partyId: pe.id, trigger: "SCHEDULED", windowKey: "week:x", now: at(8, 22), fetcher });
    assert.deepEqual(direct.status === "SKIPPED" && direct.code, "QUIET_HOURS");
    await reminders.whatsappReminderSweep(at(8, 10), fetcher, { shops: [shop, other] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].auth, "Bearer other-shop-token-value");
    await reminders.whatsappReminderSweep(at(8, 11), fetcher, { shops: [shop, other] });
    await reminders.whatsappReminderSweep(at(9, 11), fetcher, { shops: [shop, other] });
    assert.equal(calls.length, 1, "one send per party per window");
    const scheduled = await db.whatsAppReminderSend.findFirstOrThrow({ where: { shop: other } });
    assert.deepEqual([scheduled.trigger, scheduled.status], ["SCHEDULED", "SUBMITTED"]);
    assert.ok(scheduled.windowKey.startsWith("week:"));
    assert.equal((await db.whatsAppReminderSetting.findUniqueOrThrow({ where: { shop: other } })).lastWindowKey, scheduled.windowKey);
    assert.ok(!(await reminders.loadReminderHistory(shop)).some((item) => item.partyId === pe.id), "history is store scoped");
  } finally {
    for (const tenant of [shop, other]) {
      await db.whatsAppReminderSend.deleteMany({ where: { shop: tenant } });
      await db.whatsAppReminderSetting.deleteMany({ where: { shop: tenant } });
      await db.ledgerPartyPhone.deleteMany({ where: { shop: tenant } });
      await redactStore(tenant);
    }
    await db.$disconnect();
  }
});
