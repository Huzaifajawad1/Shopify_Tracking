import { logShopFailure, rotateShops } from "../rotation.server";
import type { Prisma } from "@prisma/client";
import db from "../../db.server";
import { openSecret, protectedReference, sealSecret } from "../secrets.server";
import { whatsappRecipientKey } from "../support.server";
import { whatsappRecipient } from "../whatsapp";
import { DEFAULT_SHARE_DAYS, createStatementShare } from "../documents/statement-share.server";
import { sendTemplateMessage } from "../whatsapp-cloud.server";
import {
  DEFAULT_INTERVAL_HOURS, classifyFailure, cleanInterval, cleanStatementLink, failureText, inQuietHours, intervalAllowed,
  reminderComponents, scheduleDue, statusRank, validReminderTemplate, windowKey,
} from "../whatsapp-reminders";
import type { FailureReason, ReminderSchedule, ReminderTrigger } from "../whatsapp-reminders";
import { LedgerInputError, ageEntries, balanceMinor, karachiToday, merchantLabel } from "./ledger";
import { phoneContext, toEntryLike } from "./ledger.server";
import type { Actor } from "./ledger.server";

type Tx = Prisma.TransactionClient;

/** Same binding the COD confirmation setup uses (support.server.ts), so one saved token serves both. */
export const tokenContext = (shop: string) => JSON.stringify(["whatsapp-token", shop]);
export const partyPhoneContext = (shop: string, partyId: string) => JSON.stringify(["ledger-party-phone", shop, partyId]);

const sweepCap = 40;
const bulkCap = 100;
const staleSendingMs = 15 * 60_000;

// ---- settings --------------------------------------------------------------

export async function loadReminderSettings(shop: string) {
  const [setting, connection] = await Promise.all([
    db.whatsAppReminderSetting.findUnique({ where: { shop } }),
    db.whatsAppConnection.findUnique({ where: { shop }, select: { phoneNumberId: true, graphVersion: true } }),
  ]);
  return {
    connected: Boolean(connection),
    enabled: Boolean(setting?.enabled && connection),
    templateName: setting?.templateName ?? "", language: setting?.language ?? "en",
    intervalHours: setting?.intervalHours ?? DEFAULT_INTERVAL_HOURS,
    schedule: (setting?.schedule ?? "OFF") as ReminderSchedule, scheduleDay: setting?.scheduleDay ?? 0,
    statementLink: setting?.statementLink ?? "", includeStatementShare: setting?.includeStatementShare ?? false,
  };
}

export async function saveReminderSettings(actor: Actor, input: {
  enabled: boolean; templateName: string; language: string; intervalHours: unknown; schedule: string; scheduleDay: unknown; statementLink: string; includeStatementShare?: boolean;
}) {
  const templateName = input.templateName.trim();
  const language = input.language.trim();
  if (!validReminderTemplate(templateName, language)) {
    throw new LedgerInputError("Enter the approved template name (lowercase letters, digits, underscores) and language code such as en or ur.");
  }
  const intervalHours = cleanInterval(input.intervalHours);
  if (intervalHours === null) throw new LedgerInputError("The reminder interval must be between 24 and 720 hours.");
  if (!["OFF", "WEEKLY", "MONTHLY"].includes(input.schedule)) throw new LedgerInputError("Choose a valid schedule.");
  const schedule = input.schedule as ReminderSchedule;
  const day = Number(input.scheduleDay);
  const maxDay = schedule === "WEEKLY" ? 6 : 28;
  const minDay = schedule === "MONTHLY" ? 1 : 0;
  if (schedule !== "OFF" && (!Number.isInteger(day) || day < minDay || day > maxDay)) throw new LedgerInputError("Choose a valid schedule day.");
  const statementLink = cleanStatementLink(input.statementLink);
  if (input.statementLink.trim() && !statementLink) throw new LedgerInputError("The statement link must be a plain https URL.");
  if (input.enabled && !(await db.whatsAppConnection.findUnique({ where: { shop: actor.shop }, select: { shop: true } }))) {
    throw new LedgerInputError("Connect WhatsApp (phone number id and access token) in WhatsApp setup before enabling Cloud API reminders.");
  }
  const data = {
    enabled: input.enabled, templateName, language, intervalHours, schedule, scheduleDay: schedule === "OFF" ? 0 : day,
    statementLink, includeStatementShare: input.includeStatementShare === true, updatedBy: actor.actorId,
  };
  await db.whatsAppReminderSetting.upsert({ where: { shop: actor.shop }, create: { shop: actor.shop, ...data }, update: data });
  return { message: "Reminder settings saved." };
}

async function cloudConfig(shop: string) {
  const [setting, connection] = await Promise.all([
    db.whatsAppReminderSetting.findUnique({ where: { shop } }),
    db.whatsAppConnection.findUnique({ where: { shop } }),
  ]);
  return setting?.enabled && connection ? { setting, connection } : null;
}

// ---- saved numbers ---------------------------------------------------------

export async function savePartyPhone(actor: Actor, partyId: string, phone: string) {
  const recipient = whatsappRecipient(phone);
  if (!recipient) throw new LedgerInputError("Enter a valid mobile number, for example 03001234567.");
  const party = await db.ledgerParty.findUnique({ where: { shop_id: { shop: actor.shop, id: partyId } } });
  if (!party) throw new LedgerInputError("Party not found.");
  if (!party.whatsappOptIn) throw new LedgerInputError("Record WhatsApp consent before saving a number for automatic reminders.");
  if (!party.phoneRef || protectedReference(recipient, phoneContext(actor.shop)) !== party.phoneRef) {
    throw new LedgerInputError(`That number does not match the saved number${party.phoneHint ? ` ending in ${party.phoneHint}` : ""}.`);
  }
  const ciphertext = sealSecret(recipient, partyPhoneContext(actor.shop, partyId));
  await db.ledgerPartyPhone.upsert({
    where: { shop_partyId: { shop: actor.shop, partyId } },
    create: { shop: actor.shop, partyId, ciphertext, savedBy: actor.actorId }, update: { ciphertext, savedBy: actor.actorId, savedAt: new Date() },
  });
}

export async function clearPartyPhone(actor: Actor, partyId: string) {
  await db.ledgerPartyPhone.deleteMany({ where: { shop: actor.shop, partyId } });
}

function savedRecipient(shop: string, partyId: string, ciphertext: string | undefined) {
  if (!ciphertext) return null;
  try {
    return openSecret(ciphertext, partyPhoneContext(shop, partyId));
  } catch {
    return null;
  }
}

export async function reminderPartyInfo(shop: string, partyId: string) {
  const [cfg, saved] = await Promise.all([
    cloudConfig(shop), db.ledgerPartyPhone.findUnique({ where: { shop_partyId: { shop, partyId } }, select: { savedAt: true } }),
  ]);
  return { cloudReady: Boolean(cfg), hasSavedNumber: Boolean(saved), savedAt: saved?.savedAt.toISOString() ?? null };
}

// ---- sending ---------------------------------------------------------------

export type SkipCode =
  | "NO_CLOUD" | "NO_CONSENT" | "NUMBER_INVALID" | "NUMBER_MISMATCH" | "SUPPRESSED" | "NO_BALANCE" | "INTERVAL" | "QUIET_HOURS"
  | "ALREADY_IN_WINDOW" | "NO_SAVED_NUMBER" | "ARCHIVED";

export type SendResult =
  | { status: "SUBMITTED"; sendId: string; message: string }
  | { status: "REJECTED"; sendId: string; reason: FailureReason; message: string }
  | { status: "UNKNOWN"; sendId: string; message: string }
  | { status: "SKIPPED"; code: SkipCode; message: string };

const skipped = (code: SkipCode, message: string): SendResult => ({ status: "SKIPPED", code, message });

export type SendOptions = {
  actor: Actor; partyId: string; trigger: ReminderTrigger; windowKey: string; phone?: string | null; now?: Date; fetcher?: typeof fetch;
};

export async function sendCloudReminder(options: SendOptions): Promise<SendResult> {
  const { actor, partyId, trigger } = options;
  const { shop, actorId } = actor;
  const now = options.now ?? new Date();
  if (!(await db.storeWorkspace.findFirst({ where: { shop, uninstalledAt: null }, select: { shop: true } }))) {
    return skipped("NO_CLOUD", "This store is uninstalled, so reminders are off.");
  }
  const cfg = await cloudConfig(shop);
  if (!cfg) return skipped("NO_CLOUD", "WhatsApp Cloud API reminders are not enabled for this store.");
  if (trigger === "SCHEDULED" && inQuietHours(now)) return skipped("QUIET_HOURS", "Quiet hours (21:00 to 09:00 Pakistan time). Scheduled reminders wait.");

  let recipient: string | null;
  if (options.phone) {
    recipient = whatsappRecipient(options.phone);
    if (!recipient) return skipped("NUMBER_INVALID", "Enter a valid WhatsApp number.");
  } else {
    const saved = await db.ledgerPartyPhone.findUnique({ where: { shop_partyId: { shop, partyId } }, select: { ciphertext: true } });
    recipient = savedRecipient(shop, partyId, saved?.ciphertext);
    if (!recipient) return skipped("NO_SAVED_NUMBER", "No saved number for automatic reminders. Type the number to send one reminder.");
  }

  const { setting, connection } = cfg;
  const claim = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${JSON.stringify([shop, "ledger-reminder", partyId])}, 3))`;
    const party = await tx.ledgerParty.findUnique({ where: { shop_id: { shop, id: partyId } } });
    if (!party) throw new LedgerInputError("Party not found.");
    if (party.archivedAt) return skipped("ARCHIVED", "This party is archived.");
    if (!party.whatsappOptIn) return skipped("NO_CONSENT", "This party has not given WhatsApp consent. Record consent first.");
    if (!party.phoneRef || protectedReference(recipient, phoneContext(shop)) !== party.phoneRef) {
      return skipped("NUMBER_MISMATCH", `That number does not match the saved number${party.phoneHint ? ` ending in ${party.phoneHint}` : ""}.`);
    }
    const recipientKey = whatsappRecipientKey(shop, recipient);
    if (await tx.whatsAppSuppression.findUnique({ where: { shop_recipientKey: { shop, recipientKey } }, select: { shop: true } })) {
      return skipped("SUPPRESSED", "This number has opted out of WhatsApp messages.");
    }
    const entries = (await tx.ledgerEntry.findMany({ where: { shop, partyId } })).map(toEntryLike);
    const net = balanceMinor(entries);
    if (net <= 0n) return skipped("NO_BALANCE", "There is no outstanding receivable for this party.");
    const existing = await tx.whatsAppReminderSend.findUnique({
      where: { shop_partyId_windowKey: { shop, partyId, windowKey: options.windowKey } }, select: { id: true, status: true },
    });
    if (existing && !(existing.status === "FAILED" && trigger !== "SCHEDULED")) {
      return skipped("ALREADY_IN_WINDOW", "A reminder for this party was already handled in this window.");
    }
    const last = await tx.ledgerReminder.findFirst({ where: { shop, partyId }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
    if (!intervalAllowed(last?.sentAt ?? null, setting.intervalHours, now)) {
      return skipped("INTERVAL", `A reminder was sent less than ${setting.intervalHours} hours ago.`);
    }
    const reminder = await tx.ledgerReminder.create({ data: { shop, partyId, channel: "WHATSAPP_CLOUD", amountMinor: net, sentBy: actorId } });
    const base = {
      trigger, reminderId: reminder.id, status: "SENDING" as const, providerMessageId: null, senderPhoneId: connection.phoneNumberId,
      recipientKey, templateName: setting.templateName, language: setting.language, amountMinor: net, failureReason: null,
      failureCode: null, failureDetail: null, statusAt: null, actorId,
    };
    const send = existing
      ? await tx.whatsAppReminderSend.update({ where: { id: existing.id }, data: base })
      : await tx.whatsAppReminderSend.create({ data: { shop, partyId, windowKey: options.windowKey, ...base } });
    return { sendId: send.id, reminderId: reminder.id, partyName: party.displayName, amountMinor: net };
  });
  if ("status" in claim) return claim;

  const fail = async (reason: FailureReason, code: string | null): Promise<SendResult> => {
    await db.$transaction([
      db.ledgerReminder.deleteMany({ where: { shop, id: claim.reminderId } }),
      db.whatsAppReminderSend.updateMany({
        where: { shop, id: claim.sendId, status: "SENDING" },
        data: { status: "FAILED", reminderId: null, failureReason: reason, failureCode: code, failureDetail: failureText[reason], statusAt: now },
      }),
    ]);
    return { status: "REJECTED", sendId: claim.sendId, reason, message: failureText[reason] };
  };

  let token: string;
  try {
    token = openSecret(connection.tokenCiphertext, tokenContext(shop));
  } catch {
    return fail("PERMISSION", null);
  }
  // A statement share keeps only a hash of its token, so an earlier link cannot be read back: each reminder gets its own 7-day link.
  let statementLink = setting.statementLink;
  if (setting.includeStatementShare) {
    try {
      const share = await createStatementShare({ shop, actorId }, { partyId, from: null, to: null, days: DEFAULT_SHARE_DAYS }, now);
      statementLink = new URL(`/statement/${share.token}`, new URL(process.env.SHOPIFY_APP_URL || "https://localhost").origin).toString();
    } catch {
      return fail("OTHER", null);
    }
  }
  const outcome = await sendTemplateMessage({
    phoneNumberId: connection.phoneNumberId, graphVersion: connection.graphVersion, accessToken: token, recipient,
    templateName: setting.templateName, language: setting.language,
    components: reminderComponents({
      partyName: claim.partyName, amountMinor: claim.amountMinor, storeName: merchantLabel(shop), statementLink,
    }),
  }, options.fetcher ?? fetch);

  if (outcome.status === "REJECTED") return fail(outcome.reason, outcome.code);
  if (outcome.status === "UNKNOWN") {
    await db.whatsAppReminderSend.updateMany({
      where: { shop, id: claim.sendId, status: "SENDING" },
      data: { status: "UNKNOWN", failureReason: "OTHER", failureDetail: "WhatsApp did not confirm. The message may or may not have been sent, so it will not be retried automatically.", statusAt: now },
    });
    return { status: "UNKNOWN", sendId: claim.sendId, message: "WhatsApp did not confirm the message. It was not retried." };
  }
  await db.whatsAppReminderSend.updateMany({
    where: { shop, id: claim.sendId, status: "SENDING" },
    data: { status: "SUBMITTED", providerMessageId: outcome.providerMessageId, statusAt: now },
  });
  return { status: "SUBMITTED", sendId: claim.sendId, message: "WhatsApp accepted the reminder." };
}

/** One-off send from the party page. The merchant types the number; it is saved only on explicit request. */
export async function sendManualReminder(actor: Actor, partyId: string, phone: string, saveNumber: boolean, extra: { now?: Date; fetcher?: typeof fetch } = {}) {
  if (saveNumber) await savePartyPhone(actor, partyId, phone);
  const now = extra.now ?? new Date();
  const result = await sendCloudReminder({ actor, partyId, trigger: "MANUAL", windowKey: windowKey("MANUAL", now), phone, now, fetcher: extra.fetcher });
  if (result.status === "SKIPPED") throw new LedgerInputError(result.message);
  return result;
}

// ---- bulk and scheduled ----------------------------------------------------

export type Candidate = {
  partyId: string; name: string; phoneHint: string | null; amountMinor: bigint; overdueMinor: bigint; oldestOverdueDays: number;
  hasSavedNumber: boolean; blocker: SkipCode | null; nextEligibleAt: Date | null;
};

/** Opted-in customers and other receivable parties with an overdue charge. Only saved numbers can be sent in bulk. */
export async function overdueCandidates(shop: string, now = new Date()): Promise<Candidate[]> {
  const setting = await db.whatsAppReminderSetting.findUnique({ where: { shop }, select: { intervalHours: true } });
  const intervalHours = setting?.intervalHours ?? DEFAULT_INTERVAL_HOURS;
  const parties = await db.ledgerParty.findMany({
    where: { shop, archivedAt: null, whatsappOptIn: true, phoneRef: { not: null }, kind: { not: "SUPPLIER" } },
    orderBy: { displayName: "asc" }, take: 500, select: { id: true, displayName: true, phoneHint: true },
  });
  const ids = parties.map((party) => party.id);
  const [entries, phones, last] = await Promise.all([
    db.ledgerEntry.findMany({ where: { shop, partyId: { in: ids } } }),
    db.ledgerPartyPhone.findMany({ where: { shop, partyId: { in: ids } } }),
    db.ledgerReminder.groupBy({ by: ["partyId"], where: { shop, partyId: { in: ids } }, _max: { sentAt: true } }),
  ]);
  const byParty = new Map<string, typeof entries>();
  for (const entry of entries) {
    const list = byParty.get(entry.partyId);
    if (list) list.push(entry); else byParty.set(entry.partyId, [entry]);
  }
  const savedKeys = new Map<string, string>();
  for (const phone of phones) {
    const number = savedRecipient(shop, phone.partyId, phone.ciphertext);
    if (number) savedKeys.set(phone.partyId, whatsappRecipientKey(shop, number));
  }
  const suppressed = new Set((await db.whatsAppSuppression.findMany({
    where: { shop, recipientKey: { in: [...savedKeys.values()] } }, select: { recipientKey: true },
  })).map((row) => row.recipientKey));
  const lastAt = new Map(last.map((row) => [row.partyId, row._max.sentAt]));
  const today = karachiToday(now);
  const rows: Candidate[] = [];
  for (const party of parties) {
    const list = (byParty.get(party.id) ?? []).map(toEntryLike);
    const net = balanceMinor(list);
    if (net <= 0n) continue;
    const overdue = ageEntries(list, today, "GAVE").openCharges.filter((charge) => charge.daysOverdue >= 1);
    if (!overdue.length) continue;
    const sent = lastAt.get(party.id) ?? null;
    const next = sent ? new Date(sent.getTime() + intervalHours * 3_600_000) : null;
    const key = savedKeys.get(party.id);
    const blocker: SkipCode | null = !key ? "NO_SAVED_NUMBER" : suppressed.has(key) ? "SUPPRESSED"
      : !intervalAllowed(sent, intervalHours, now) ? "INTERVAL" : null;
    rows.push({
      partyId: party.id, name: party.displayName, phoneHint: party.phoneHint, amountMinor: net,
      overdueMinor: overdue.reduce((sum, charge) => sum + charge.remainingMinor, 0n),
      oldestOverdueDays: Math.max(...overdue.map((charge) => charge.daysOverdue)),
      hasSavedNumber: Boolean(key), blocker, nextEligibleAt: blocker === "INTERVAL" ? next : null,
    });
  }
  return rows.sort((a, b) => b.oldestOverdueDays - a.oldestOverdueDays);
}

export type BatchSummary = { submitted: number; failed: number; unknown: number; skipped: number; stoppedForRateLimit: boolean; results: { partyId: string; result: SendResult }[] };

async function runBatch(actor: Actor, partyIds: string[], trigger: ReminderTrigger, key: string, now: Date, fetcher?: typeof fetch) {
  const summary: BatchSummary = { submitted: 0, failed: 0, unknown: 0, skipped: 0, stoppedForRateLimit: false, results: [] };
  for (const partyId of partyIds) {
    const result = await sendCloudReminder({ actor, partyId, trigger, windowKey: key, now, fetcher });
    summary.results.push({ partyId, result });
    if (result.status === "SUBMITTED") summary.submitted++;
    else if (result.status === "UNKNOWN") summary.unknown++;
    else if (result.status === "REJECTED") {
      summary.failed++;
      if (result.reason === "RATE_LIMIT" || result.reason === "PERMISSION") {
        summary.stoppedForRateLimit = true;
        break;
      }
    } else {
      summary.skipped++;
      if (result.code === "NO_CLOUD" || result.code === "QUIET_HOURS") break;
    }
  }
  return summary;
}

/** Sends to the selected parties that are still eligible. Each party is idempotent per day window. */
export async function sendBulkReminders(actor: Actor, partyIds: string[], extra: { now?: Date; fetcher?: typeof fetch } = {}) {
  const now = extra.now ?? new Date();
  const wanted = new Set(partyIds.slice(0, bulkCap));
  const eligible = (await overdueCandidates(actor.shop, now)).filter((row) => wanted.has(row.partyId) && !row.blocker);
  return runBatch(actor, eligible.map((row) => row.partyId), "BULK", windowKey("BULK", now), now, extra.fetcher);
}

/** Worker entry point. Processes each shop whose weekly or monthly window is due and not yet completed. */
export async function whatsappReminderSweep(now = new Date(), fetcher?: typeof fetch, scope: { shops?: string[] } = {}) {
  // `scope.shops` limits the sweep to those shops (tests sharing a database); the worker passes none and sweeps every shop.
  await db.whatsAppReminderSend.updateMany({
    where: { status: "SENDING", createdAt: { lt: new Date(now.getTime() - staleSendingMs) }, ...(scope.shops ? { shop: { in: scope.shops } } : {}) },
    data: { status: "UNKNOWN", failureReason: "OTHER", failureDetail: "The result was not recorded. The message may or may not have been sent.", statusAt: now },
  });
  if (inQuietHours(now)) return { shops: 0 };
  const active = new Set((await db.storeWorkspace.findMany({ where: { uninstalledAt: null }, select: { shop: true } })).map((row) => row.shop));
  const settings = (await db.whatsAppReminderSetting.findMany({ where: { enabled: true, schedule: { not: "OFF" }, ...(scope.shops ? { shop: { in: scope.shops } } : {}) } })).filter((row) => active.has(row.shop));
  let shops = 0;
  for (const setting of rotateShops("whatsapp-reminders", settings, (row) => row.shop)) {
    try {
    const schedule = setting.schedule as "WEEKLY" | "MONTHLY";
    const key = windowKey(schedule, now);
    if (setting.lastWindowKey === key || !scheduleDue(schedule, setting.scheduleDay, now)) continue;
    const actor = { shop: setting.shop, actorId: "system:whatsapp-reminders" };
    const rows = (await overdueCandidates(setting.shop, now)).filter((row) => !row.blocker);
    const batch = rows.slice(0, sweepCap);
    const summary = await runBatch(actor, batch.map((row) => row.partyId), "SCHEDULED", key, now, fetcher);
    shops++;
    // A window is complete only when every candidate was reached and the provider did not stop the run.
    if (rows.length <= sweepCap && !summary.stoppedForRateLimit && summary.results.length === batch.length) {
      await db.whatsAppReminderSetting.updateMany({ where: { shop: setting.shop }, data: { lastWindowKey: key } });
    }
    } catch (error) { logShopFailure("WhatsApp reminder sweep", error); }
  }
  return { shops };
}

// ---- history ---------------------------------------------------------------

export async function loadReminderHistory(shop: string, limit = 100) {
  const sends = await db.whatsAppReminderSend.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: limit });
  const parties = await db.ledgerParty.findMany({
    where: { shop, id: { in: [...new Set(sends.map((send) => send.partyId))] } }, select: { id: true, displayName: true },
  });
  const names = new Map(parties.map((party) => [party.id, party.displayName]));
  return sends.map((send) => ({
    id: send.id, partyId: send.partyId, name: names.get(send.partyId) ?? "Removed party", trigger: send.trigger, status: send.status,
    amountMinor: send.amountMinor.toString(), failureReason: send.failureReason, failureCode: send.failureCode, failureDetail: send.failureDetail,
    createdAt: send.createdAt.toISOString(), statusAt: send.statusAt?.toISOString() ?? null,
  }));
}

// ---- webhook hooks (called inside the callback transaction) ----------------

const webhookTarget = { sent: "SENT", delivered: "DELIVERED", read: "READ" } as const;

/** Returns "handled" for a known reminder message, "pending" when a send is still being committed, "none" otherwise. */
export async function applyReminderDelivery(tx: Tx, event: {
  shop: string; phoneId: string; recipientKey: string; outboundId: string; status: "sent" | "delivered" | "read" | "failed"; at: Date; errorCode: number | null;
}): Promise<"handled" | "pending" | "none"> {
  const { shop, phoneId, recipientKey, outboundId } = event;
  const send = await tx.whatsAppReminderSend.findFirst({
    where: { shop, senderPhoneId: phoneId, recipientKey, providerMessageId: outboundId }, select: { id: true, reminderId: true },
  });
  if (!send) {
    const sending = await tx.whatsAppReminderSend.findFirst({ where: { shop, recipientKey, status: "SENDING" }, select: { id: true } });
    return sending ? "pending" : "none";
  }
  if (event.status === "failed") {
    const reason = classifyFailure(event.errorCode);
    const changed = await tx.whatsAppReminderSend.updateMany({
      where: { id: send.id, status: { in: ["SUBMITTED", "SENT"] } },
      data: {
        status: "FAILED", reminderId: null, failureReason: reason, failureCode: event.errorCode === null ? null : String(event.errorCode),
        failureDetail: failureText[reason], statusAt: event.at,
      },
    });
    // A failed delivery does not use up the reminder interval.
    if (changed.count && send.reminderId) await tx.ledgerReminder.deleteMany({ where: { shop, id: send.reminderId } });
    return "handled";
  }
  const target = webhookTarget[event.status];
  const lower = Object.keys(statusRank).filter((name) => statusRank[name] >= 1 && statusRank[name] < statusRank[target]);
  await tx.whatsAppReminderSend.updateMany({
    where: { id: send.id, status: { in: lower as ("SUBMITTED" | "SENT" | "DELIVERED")[] } },
    data: { status: target, statusAt: event.at },
  });
  return "handled";
}

/** Inbound STOP-style message: suppress the number, withdraw consent and erase any saved number. */
export async function applyReminderOptOut(tx: Tx, shop: string, sender: string) {
  const recipientKey = whatsappRecipientKey(shop, sender);
  await tx.whatsAppSuppression.upsert({
    where: { shop_recipientKey: { shop, recipientKey } }, create: { shop, recipientKey, updatedBy: "whatsapp-opt-out" }, update: {},
  });
  const parties = await tx.ledgerParty.findMany({ where: { shop, phoneRef: protectedReference(sender, phoneContext(shop)) }, select: { id: true } });
  if (!parties.length) return;
  const ids = parties.map((party) => party.id);
  await tx.ledgerPartyPhone.deleteMany({ where: { shop, partyId: { in: ids } } });
  await tx.ledgerParty.updateMany({ where: { shop, id: { in: ids } }, data: { whatsappOptIn: false, optInAt: null, optInBy: null } });
}
