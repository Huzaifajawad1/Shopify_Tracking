import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("a reminder with the statement option on sends a fresh hashed 7-day share link as variable 4", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  env.SHOPIFY_APP_URL = "https://app.example.test";
  const { default: db } = await import("../app/db.server");
  const ledger = await import("../app/services/ledger/ledger.server");
  const reminders = await import("../app/services/ledger/reminders.server");
  const { saveWhatsAppSetup } = await import("../app/services/support.server");
  const { redactStore } = await import("../app/services/privacy.server");
  const suffix = randomUUID();
  const shop = `wa-stmt-${suffix}.myshopify.com`;
  const actor = { shop, actorId: "staff-1" };
  const bodies: { template: { components: { parameters: { text: string }[] }[] } }[] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }] }), { status: 200 });
  };
  const settings = (includeStatementShare: boolean) => reminders.saveReminderSettings(actor, {
    enabled: true, templateName: "khata_reminder", language: "en", intervalHours: "24", schedule: "OFF", scheduleDay: "0",
    statementLink: "https://example.test/fixed", includeStatementShare,
  });
  try {
    await db.storeWorkspace.create({ data: { shop } });
    await saveWhatsAppSetup(shop, { phoneNumberId: `${Math.floor(1+Math.random()*8)}${String(Math.floor(Math.random() * 1e14)).padStart(14, "0")}`, graphVersion: "v23.0", templateName: "cod_confirm", language: "en", usesOrderName: true, accessToken: "EAAB-statement-test-token" });
    const phone = "03001234571";
    const party = await ledger.createParty(actor, {
      kind: "CUSTOMER", displayName: "Party S", phone, whatsappOptIn: true, supplierId: "", creditLimitMinor: null, notes: "",
    });
    await ledger.recordEntry(actor, {
      partyId: party.id, direction: "GAVE", amountMinor: 500_000n, occurredOn: "2026-10-01", method: "CASH", reference: "", dueOn: "2026-10-15",
      note: "", nonce: `form:${randomUUID()}`, cashAccount: null,
    });
    const t0 = new Date(Date.now() + 5 * 3_600_000);
    t0.setUTCHours(10, 0, 0, 0);
    const now = new Date(t0.getTime() - 5 * 3_600_000);

    // Option off: the merchant's own link is used and no share row is created.
    await settings(false);
    const first = await reminders.sendManualReminder(actor, party.id, phone, false, { fetcher, now });
    assert.equal(first.status, "SUBMITTED");
    assert.equal(bodies[0].template.components[0].parameters[3].text, "https://example.test/fixed");
    assert.equal(await db.statementShare.count({ where: { shop } }), 0);

    // Option on: a new share link, stored only as a digest, valid for 7 days.
    await settings(true);
    const later = new Date(now.getTime() + 2 * 86_400_000);
    const second = await reminders.sendManualReminder(actor, party.id, phone, false, { fetcher, now: later });
    assert.equal(second.status, "SUBMITTED");
    const link = bodies[1].template.components[0].parameters[3].text;
    const match = /^https:\/\/app\.example\.test\/statement\/([A-Za-z0-9_-]{43})$/.exec(link);
    assert.ok(match, `unexpected link ${link}`);
    const shares = await db.statementShare.findMany({ where: { shop } });
    assert.equal(shares.length, 1);
    assert.equal(shares[0].partyId, party.id);
    assert.equal(shares[0].digest, createHash("sha256").update(match[1]).digest("hex"));
    assert.ok(!JSON.stringify(shares).includes(match[1]), "the raw token is never stored");
    assert.equal(shares[0].expiresAt.getTime() - later.getTime(), 7 * 86_400_000);
    assert.equal(shares[0].createdBy, "staff-1");
  } finally {
    await db.statementShare.deleteMany({ where: { shop } });
    await db.whatsAppReminderSend.deleteMany({ where: { shop } });
    await db.whatsAppReminderSetting.deleteMany({ where: { shop } });
    await db.ledgerPartyPhone.deleteMany({ where: { shop } });
    await redactStore(shop);
    await db.$disconnect();
  }
});
