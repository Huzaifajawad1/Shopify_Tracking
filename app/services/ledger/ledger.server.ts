import { Prisma } from "@prisma/client";
import db from "../../db.server";
import { protectedReference } from "../secrets.server";
import { whatsappRecipientKey } from "../support.server";
import { whatsappRecipient } from "../whatsapp";
import { safeCsv } from "../finance";
import {
  LedgerInputError, ageEntries, balanceMinor, buildReminderMessage, buildStatement, cashDirectionFor,
  karachiToday, merchantLabel, parseDay, phoneHint, reminderAllowed, reversalOf, totalsFromNets, waLink, formatRupees, signedMinor,
  REMINDER_INTERVAL_MS,
} from "./ledger";
import type { Direction, EntryLike, Method, PartyKind } from "./ledger";
import type { StoreRole } from "../store-roles";

export type Actor = { shop: string; actorId: string; role?: StoreRole };
type Tx = Prisma.TransactionClient;

export const phoneContext = (shop: string) => `ledger-phone:${shop}`;
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const isoDay = (value: Date) => value.toISOString().slice(0, 10);

export function cleanText(value: unknown, label: string, max: number, required = false) {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (required && !text) throw new LedgerInputError(`${label} is required.`);
  if (text.length > max) throw new LedgerInputError(`${label} must be at most ${max} characters.`);
  return text;
}

export function toEntryLike(entry: {
  id: string; direction: Direction; amountMinor: bigint; occurredOn: Date; dueOn: Date | null; reversesEntryId: string | null;
}): EntryLike {
  return {
    id: entry.id, direction: entry.direction, amountMinor: entry.amountMinor, occurredOn: isoDay(entry.occurredOn),
    dueOn: entry.dueOn ? isoDay(entry.dueOn) : null, reversesEntryId: entry.reversesEntryId,
  };
}

async function activeParty(tx: Tx | typeof db, shop: string, id: string) {
  const party = await tx.ledgerParty.findUnique({ where: { shop_id: { shop, id } } });
  if (!party) throw new LedgerInputError("Party not found.");
  return party;
}

function normalizePhone(shop: string, phone: string) {
  const recipient = whatsappRecipient(phone);
  if (!recipient) throw new LedgerInputError("Enter a valid mobile number, for example 03001234567.");
  return { recipient, phoneRef: protectedReference(recipient, phoneContext(shop)), phoneHint: phoneHint(recipient) };
}

// ---- parties ---------------------------------------------------------------

export async function createParty(actor: Actor, input: {
  kind: PartyKind; displayName: string; phone: string; whatsappOptIn: boolean; supplierId: string;
  creditLimitMinor: bigint | null; notes: string;
}) {
  const { shop, actorId } = actor;
  if (input.supplierId && input.kind !== "SUPPLIER") throw new LedgerInputError("Only supplier parties link to a purchasing supplier.");
  if (input.supplierId) {
    const supplier = await db.supplier.findUnique({ where: { shop_id: { shop, id: input.supplierId } }, select: { id: true } });
    if (!supplier) throw new LedgerInputError("Purchasing supplier not found.");
  }
  const phone = input.phone.trim() ? normalizePhone(shop, input.phone) : null;
  if (input.whatsappOptIn && !phone) throw new LedgerInputError("Enter a number to record WhatsApp consent.");
  const result = await db.ledgerParty.createManyAndReturn({
    data: [{
      shop, kind: input.kind, displayName: input.displayName, phoneRef: phone?.phoneRef ?? null, phoneHint: phone?.phoneHint ?? null,
      whatsappOptIn: input.whatsappOptIn, optInAt: input.whatsappOptIn ? new Date() : null, optInBy: input.whatsappOptIn ? actorId : null,
      supplierId: input.supplierId || null, creditLimitMinor: input.creditLimitMinor, notes: input.notes,
    }],
    skipDuplicates: true,
  });
  if (!result.length) throw new LedgerInputError("A party with this kind and name already exists.");
  return result[0];
}

export async function updateParty(actor: Actor, partyId: string, input: {
  phone: string; whatsappOptIn: boolean; creditLimitMinor: bigint | null; notes: string;
}) {
  const { shop, actorId } = actor;
  const party = await activeParty(db, shop, partyId);
  const phone = input.phone.trim() ? normalizePhone(shop, input.phone) : null;
  const optIn = input.whatsappOptIn;
  if (optIn && !phone && !party.phoneRef) throw new LedgerInputError("Enter a number to record WhatsApp consent.");
  await db.ledgerParty.update({
    where: { shop_id: { shop, id: partyId } },
    data: {
      ...(phone ? { phoneRef: phone.phoneRef, phoneHint: phone.phoneHint } : {}),
      whatsappOptIn: optIn,
      ...(optIn && !party.whatsappOptIn ? { optInAt: new Date(), optInBy: actorId } : {}),
      ...(!optIn ? { optInAt: null, optInBy: null } : {}),
      creditLimitMinor: input.creditLimitMinor, notes: input.notes,
    },
  });
}

export async function partyBalance(tx: Tx | typeof db, shop: string, partyId: string) {
  const groups = await tx.ledgerEntry.groupBy({ by: ["direction"], where: { shop, partyId }, _sum: { amountMinor: true } });
  const sum = (direction: Direction) => groups.find((group) => group.direction === direction)?._sum.amountMinor ?? 0n;
  return sum("GAVE") - sum("GOT");
}

export async function setPartyArchived(actor: Actor, partyId: string, archived: boolean) {
  const party = await activeParty(db, actor.shop, partyId);
  if (archived && (await partyBalance(db, actor.shop, partyId)) !== 0n) {
    throw new LedgerInputError("Settle the balance before archiving this party.");
  }
  await db.ledgerParty.update({ where: { shop_id: { shop: actor.shop, id: party.id } }, data: { archivedAt: archived ? new Date() : null } });
}

// ---- entries ---------------------------------------------------------------

export interface EntryInput {
  partyId: string; direction: Direction; amountMinor: bigint; occurredOn: string; method: Method; reference: string;
  dueOn: string | null; note: string; nonce: string; cashAccount: "CASH" | "BANK" | "WALLET" | null;
  /** Set when the person confirmed an entry with the same party, amount and day. */
  confirmDuplicate?: boolean;
}

export const nonceKey = (value: unknown) => {
  const text = typeof value === "string" ? value : "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(text)) throw new LedgerInputError("This form expired. Reload the page and try again.");
  return `form:${text}`;
};

export async function recordEntry(actor: Actor, input: EntryInput) {
  const { shop, actorId } = actor;
  if (input.dueOn && input.dueOn < input.occurredOn) throw new LedgerInputError("The due date cannot be before the entry date.");
  const party = await activeParty(db, shop, input.partyId);
  if (party.archivedAt) throw new LedgerInputError("This party is archived.");
  const cashDirection = cashDirectionFor(party.kind, input.direction);
  if (input.cashAccount && !cashDirection) throw new LedgerInputError("This entry does not move cash, so it cannot be posted to the cash book.");

  if (!input.confirmDuplicate) {
    // A retry of this same form (same nonce) is idempotent, not a duplicate.
    const twin = await db.ledgerEntry.findFirst({
      where: {
        shop, partyId: party.id, amountMinor: input.amountMinor, occurredOn: day(input.occurredOn), sourceType: { not: "REVERSAL" },
        NOT: { sourceType: "MANUAL", sourceId: input.nonce },
      },
      select: { id: true, createdBy: true, createdAt: true },
    });
    if (twin) {
      return {
        duplicate: true as const,
        message: `An entry for ${formatRupees(input.amountMinor)} on ${input.occurredOn} already exists for ${party.displayName} (recorded ${twin.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC by ${twin.createdBy}). Confirm to add it anyway.`,
      };
    }
  }

  const created = await db.$transaction(async (tx) => {
    const [entry] = await tx.ledgerEntry.createManyAndReturn({
      data: [{
        shop, partyId: party.id, direction: input.direction, amountMinor: input.amountMinor, occurredOn: day(input.occurredOn),
        method: input.method, reference: input.reference, sourceType: "MANUAL", sourceId: input.nonce,
        dueOn: input.dueOn ? day(input.dueOn) : null, note: input.note, createdBy: actorId,
      }],
      skipDuplicates: true,
    });
    if (entry && input.cashAccount && cashDirection) {
      await tx.cashbookEntry.create({
        data: {
          shop, account: input.cashAccount, direction: cashDirection, amountMinor: input.amountMinor,
          category: party.kind === "CUSTOMER" ? "SALES" : party.kind === "SUPPLIER" ? "SUPPLIER_PAYMENT" : "OTHER",
          occurredOn: day(input.occurredOn), reference: input.reference, ledgerEntryId: entry.id, createdBy: actorId,
        },
      });
    }
    return entry ?? null;
  });
  if (!created) return { message: "This entry was already recorded." };
  const warning = await creditLimitWarning(db, shop, party, input.direction);
  return { message: "Entry recorded.", ...(warning ? { warning } : {}) };
}

/** Exposure is what the other side owes you, or what you owe a supplier. Warn only; never block. */
export async function creditLimitWarning(
  client: Tx | typeof db, shop: string, party: { id: string; kind: PartyKind; creditLimitMinor: bigint | null }, direction?: Direction,
) {
  if (!party.creditLimitMinor) return "";
  const net = await partyBalance(client, shop, party.id);
  const exposure = party.kind === "SUPPLIER" ? -net : net;
  if (exposure <= party.creditLimitMinor) return "";
  if (direction && (party.kind === "SUPPLIER" ? direction !== "GOT" : direction !== "GAVE")) return "";
  return `Warning: the balance of ${formatRupees(exposure)} is above the credit limit of ${formatRupees(party.creditLimitMinor)}.`;
}

export async function reversalThreshold(shop: string) {
  return (await db.ledgerSetting.findUnique({ where: { shop }, select: { reversalApprovalMinor: true } }))?.reversalApprovalMinor ?? null;
}

export async function setReversalThreshold(actor: Actor, minor: bigint | null) {
  if (actor.role !== "OWNER") throw new LedgerInputError("Only the store owner can change the reversal approval threshold.");
  await db.ledgerSetting.upsert({
    where: { shop: actor.shop }, create: { shop: actor.shop, reversalApprovalMinor: minor, updatedBy: actor.actorId },
    update: { reversalApprovalMinor: minor, updatedBy: actor.actorId },
  });
}

export async function reverseEntry(actor: Actor, entryId: string, reason: string) {
  const { shop, actorId } = actor;
  const note = cleanText(reason, "Reason", 300, true);
  if (note.length < 3) throw new LedgerInputError("Give a short reason for the reversal.");
  const entry = await db.ledgerEntry.findUnique({ where: { shop_id: { shop, id: entryId } } });
  if (!entry) throw new LedgerInputError("Entry not found.");
  if (entry.sourceType === "INVOICE") {
    throw new LedgerInputError("An invoice entry cannot be reversed by hand. Void the invoice instead and the ledger entry is reversed with it.");
  }
  const threshold = await reversalThreshold(shop);
  if (threshold && entry.amountMinor >= threshold && actor.role !== "OWNER" && actor.role !== "FINANCE") {
    throw new LedgerInputError(`Reversing ${formatRupees(entry.amountMinor)} needs the owner or finance role (limit ${formatRupees(threshold)}).`);
  }
  const undo = reversalOf(entry);
  const today = day(karachiToday());
  return db.$transaction(async (tx) => {
    const [reversal] = await tx.ledgerEntry.createManyAndReturn({
      data: [{
        shop, partyId: entry.partyId, direction: undo.direction, amountMinor: undo.amountMinor, occurredOn: today,
        method: entry.method, reference: entry.reference, sourceType: "REVERSAL", sourceId: entry.id,
        reversesEntryId: entry.id, note, createdBy: actorId,
      }],
      skipDuplicates: true,
    });
    if (!reversal) return { message: "This entry was already reversed." };
    const cash = await tx.cashbookEntry.findUnique({ where: { shop_ledgerEntryId: { shop, ledgerEntryId: entry.id } } });
    if (cash) {
      await tx.cashbookEntry.create({
        data: {
          shop, account: cash.account, direction: cash.direction === "IN" ? "OUT" : "IN", amountMinor: cash.amountMinor,
          category: cash.category, occurredOn: today, reference: cash.reference, ledgerEntryId: reversal.id,
          reversesId: cash.id, createdBy: actorId,
        },
      });
    }
    return { message: "Entry reversed." };
  });
}

export async function postPurchaseReceipt(actor: Actor, input: {
  partyId: string; receiptId: string; amountMinor: bigint; dueOn: string | null; note: string;
}) {
  const { shop, actorId } = actor;
  const party = await activeParty(db, shop, input.partyId);
  if (party.kind !== "SUPPLIER" || !party.supplierId) throw new LedgerInputError("Link this party to a purchasing supplier first.");
  if (party.archivedAt) throw new LedgerInputError("This party is archived.");
  const receipt = await db.purchaseReceipt.findFirst({
    where: { shop, id: input.receiptId },
    select: { id: true, reference: true, receivedAt: true, purchaseOrder: { select: { supplierId: true, reference: true } } },
  });
  if (!receipt) throw new LedgerInputError("Purchase receipt not found.");
  if (receipt.purchaseOrder.supplierId !== party.supplierId) throw new LedgerInputError("This receipt belongs to a different supplier.");
  const occurredOn = isoDay(new Date(receipt.receivedAt.getTime() + 5 * 3_600_000));
  if (input.dueOn && input.dueOn < occurredOn) throw new LedgerInputError("The due date cannot be before the receipt date.");
  const result = await db.ledgerEntry.createManyAndReturn({
    data: [{
      shop, partyId: party.id, direction: "GOT", amountMinor: input.amountMinor, occurredOn: day(occurredOn), method: "OTHER",
      reference: `${receipt.purchaseOrder.reference}/${receipt.reference}`.slice(0, 120), sourceType: "PURCHASE_RECEIPT",
      sourceId: receipt.id, dueOn: input.dueOn ? day(input.dueOn) : null, note: input.note, createdBy: actorId,
    }],
    skipDuplicates: true,
  });
  return { message: result.length ? "Supplier bill posted from the receipt." : "This receipt was already posted." };
}

export async function postOrder(actor: Actor, input: { partyId: string; orderRef: string; dueOn: string | null; allowCod: boolean }) {
  const { shop, actorId } = actor;
  const party = await activeParty(db, shop, input.partyId);
  if (party.kind !== "CUSTOMER") throw new LedgerInputError("Orders can only be posted to customer parties.");
  if (party.archivedAt) throw new LedgerInputError("This party is archived.");
  const ref = cleanText(input.orderRef, "Order", 120, true);
  const orders = await db.merchantOrder.findMany({
    where: { shop, OR: [{ id: ref }, { name: ref }, { name: `#${ref.replace(/^#/, "")}` }] },
    select: { id: true, name: true, currency: true, totalMinor: true, paymentMethod: true, cancelledAt: true, orderDate: true },
    take: 2,
  });
  if (orders.length !== 1) throw new LedgerInputError(orders.length ? "More than one order matches. Use the order id." : "Order not found in this store.");
  const [order] = orders;
  if (order.cancelledAt) throw new LedgerInputError("This order is cancelled.");
  if (order.currency !== "PKR") throw new LedgerInputError("Only PKR orders can be posted to the khata.");
  if (order.paymentMethod === "COD" && !input.allowCod) {
    throw new LedgerInputError("COD orders are settled through courier remittance in Finance. Confirm this is a credit sale to post it here.");
  }
  if (order.totalMinor <= 0n) throw new LedgerInputError("This order has no total to post.");
  const occurredOn = isoDay(new Date(order.orderDate.getTime() + 5 * 3_600_000));
  if (input.dueOn && input.dueOn < occurredOn) throw new LedgerInputError("The due date cannot be before the order date.");
  const result = await db.ledgerEntry.createManyAndReturn({
    data: [{
      shop, partyId: party.id, direction: "GAVE", amountMinor: order.totalMinor, occurredOn: day(occurredOn), method: "OTHER",
      reference: order.name.slice(0, 120), sourceType: "ORDER", sourceId: order.id,
      dueOn: input.dueOn ? day(input.dueOn) : null, createdBy: actorId,
    }],
    skipDuplicates: true,
  });
  return { message: result.length ? `Order ${order.name} posted as a credit sale.` : "This order was already posted." };
}

// ---- reminders ---------------------------------------------------------------

export async function sendReminder(actor: Actor, partyId: string, phoneInput: string) {
  const { shop, actorId } = actor;
  const recipient = whatsappRecipient(phoneInput);
  if (!recipient) throw new LedgerInputError("Enter a valid WhatsApp number.");
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${JSON.stringify([shop, "ledger-reminder", partyId])}, 3))`;
    const party = await activeParty(tx, shop, partyId);
    if (!party.whatsappOptIn) throw new LedgerInputError("This party has not given WhatsApp consent. Record consent first.");
    if (!party.phoneRef || protectedReference(recipient, phoneContext(shop)) !== party.phoneRef) {
      throw new LedgerInputError(`That number does not match the saved number${party.phoneHint ? ` ending in ${party.phoneHint}` : ""}.`);
    }
    const suppressed = await tx.whatsAppSuppression.findUnique({
      where: { shop_recipientKey: { shop, recipientKey: whatsappRecipientKey(shop, recipient) } }, select: { shop: true },
    });
    if (suppressed) throw new LedgerInputError("This number has opted out of WhatsApp messages.");
    const entries = (await tx.ledgerEntry.findMany({ where: { shop, partyId } })).map(toEntryLike);
    const net = balanceMinor(entries);
    if (net <= 0n) throw new LedgerInputError("There is no outstanding receivable for this party.");
    const last = await tx.ledgerReminder.findFirst({ where: { shop, partyId }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
    if (!reminderAllowed(last?.sentAt ?? null)) {
      const next = new Date(last!.sentAt.getTime() + REMINDER_INTERVAL_MS);
      throw new LedgerInputError(`A reminder was already sent in the last 24 hours. Try again after ${next.toISOString().slice(0, 16).replace("T", " ")} UTC.`);
    }
    const due = ageEntries(entries, karachiToday(), "GAVE").openCharges[0]?.dueOn ?? null;
    const text = buildReminderMessage({ merchant: merchantLabel(shop), partyName: party.displayName, amountMinor: net, dueOn: due });
    await tx.ledgerReminder.create({ data: { shop, partyId, channel: "WA_LINK", amountMinor: net, sentBy: actorId } });
    return { message: "Reminder logged. Open WhatsApp to send it.", link: waLink(recipient, text), text };
  });
}

// ---- reads -------------------------------------------------------------------

export async function loadHome(shop: string, search: string, kind: PartyKind | null) {
  const query = search.trim().slice(0, 80);
  const [parties, groups] = await Promise.all([
    db.ledgerParty.findMany({
      where: {
        shop, ...(kind ? { kind } : {}), ...(query ? { displayName: { contains: query, mode: "insensitive" } } : {}),
      },
      orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { displayName: "asc" }],
      take: 300,
      select: { id: true, kind: true, displayName: true, phoneHint: true, archivedAt: true, whatsappOptIn: true },
    }),
    db.ledgerEntry.groupBy({ by: ["partyId", "direction"], where: { shop }, _sum: { amountMinor: true } }),
  ]);
  const nets = new Map<string, bigint>();
  for (const group of groups) {
    nets.set(group.partyId, (nets.get(group.partyId) ?? 0n) + signedMinor({ direction: group.direction, amountMinor: group._sum.amountMinor ?? 0n }));
  }
  return {
    parties: parties.map((party) => ({ ...party, archivedAt: party.archivedAt?.toISOString() ?? null, netMinor: (nets.get(party.id) ?? 0n).toString() })),
    totals: totalsFromNets([...nets.values()]),
  };
}

export async function loadParty(shop: string, partyId: string) {
  const party = await db.ledgerParty.findUnique({ where: { shop_id: { shop, id: partyId } } });
  if (!party) return null;
  const rows = await db.ledgerEntry.findMany({ where: { shop, partyId }, orderBy: [{ occurredOn: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
  const entries = rows.map(toEntryLike);
  const net = balanceMinor(entries);
  const today = karachiToday();
  const reversed = new Set(rows.flatMap((row) => (row.reversesEntryId ? [row.reversesEntryId] : [])));
  let unposted: { id: string; label: string }[] = [];
  if (party.kind === "SUPPLIER" && party.supplierId) {
    const posted = new Set(rows.flatMap((row) => (row.sourceType === "PURCHASE_RECEIPT" && row.sourceId ? [row.sourceId] : [])));
    const receipts = await db.purchaseReceipt.findMany({
      where: { shop, purchaseOrder: { supplierId: party.supplierId } }, orderBy: { receivedAt: "desc" }, take: 50,
      select: { id: true, reference: true, receivedAt: true, purchaseOrder: { select: { reference: true } } },
    });
    unposted = receipts.filter((receipt) => !posted.has(receipt.id)).map((receipt) => ({
      id: receipt.id, label: `${receipt.purchaseOrder.reference} / ${receipt.reference} (${isoDay(receipt.receivedAt)})`,
    }));
  }
  const lastReminder = await db.ledgerReminder.findFirst({ where: { shop, partyId }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
  const ageing = ageEntries(entries, today, party.kind === "SUPPLIER" ? "GOT" : "GAVE");
  const creditWarning = await creditLimitWarning(db, shop, party);
  return {
    creditWarning,
    party: {
      id: party.id, kind: party.kind, displayName: party.displayName, phoneHint: party.phoneHint, hasPhone: Boolean(party.phoneRef),
      whatsappOptIn: party.whatsappOptIn, optInAt: party.optInAt?.toISOString() ?? null, supplierId: party.supplierId,
      creditLimitMinor: party.creditLimitMinor?.toString() ?? null, notes: party.notes, archived: Boolean(party.archivedAt),
    },
    netMinor: net.toString(),
    ageing: {
      buckets: Object.fromEntries(Object.entries(ageing.buckets).map(([key, value]) => [key, value.toString()])) as Record<string, string>,
      unallocatedCreditMinor: ageing.unallocatedCreditMinor.toString(),
    },
    entries: rows.map((row) => ({
      id: row.id, direction: row.direction, amountMinor: row.amountMinor.toString(), occurredOn: isoDay(row.occurredOn),
      dueOn: row.dueOn ? isoDay(row.dueOn) : null, method: row.method, reference: row.reference, sourceType: row.sourceType,
      note: row.note, createdBy: row.createdBy, reversed: reversed.has(row.id), reversesEntryId: row.reversesEntryId,
    })).reverse().slice(0, 300),
    unposted,
    lastReminderAt: lastReminder?.sentAt.toISOString() ?? null,
    today,
  };
}

export async function loadStatement(shop: string, partyId: string, fromInput: string | null, toInput: string | null) {
  const party = await db.ledgerParty.findUnique({ where: { shop_id: { shop, id: partyId } } });
  if (!party) return null;
  const today = karachiToday();
  const to = toInput ? parseDay(toInput, "To date") : today;
  const from = fromInput ? parseDay(fromInput, "From date") : `${to.slice(0, 4)}-01-01`;
  if (from > to) throw new LedgerInputError("The start date must not be after the end date.");
  const rows = await db.ledgerEntry.findMany({ where: { shop, partyId }, orderBy: [{ occurredOn: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
  const entries = rows.map((row) => ({ ...toEntryLike(row), method: row.method, reference: row.reference, note: row.note, sourceType: row.sourceType }));
  const statement = buildStatement(entries, from, to);
  return { merchant: merchantLabel(shop), party: { displayName: party.displayName, kind: party.kind }, from, to, today, ...statement };
}

// ---- audit log ---------------------------------------------------------------

export async function loadAudit(shop: string, filter: { partyId: string | null; from: string | null; to: string | null }) {
  const from = filter.from ? parseDay(filter.from, "From date") : null;
  const to = filter.to ? parseDay(filter.to, "To date") : null;
  if (from && to && from > to) throw new LedgerInputError("The start date must not be after the end date.");
  const rows = await db.ledgerEntry.findMany({
    where: {
      shop, ...(filter.partyId ? { partyId: filter.partyId } : {}),
      ...(from || to ? { createdAt: { ...(from ? { gte: day(from) } : {}), ...(to ? { lt: new Date(day(to).getTime() + 86_400_000) } : {}) } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200,
  });
  const [parties, reversals] = await Promise.all([
    db.ledgerParty.findMany({ where: { shop }, select: { id: true, displayName: true }, orderBy: { displayName: "asc" }, take: 500 }),
    rows.length ? db.ledgerEntry.findMany({ where: { shop, reversesEntryId: { in: rows.map((row) => row.id) } }, select: { reversesEntryId: true, createdBy: true, createdAt: true, note: true } }) : [],
  ]);
  const names = new Map(parties.map((party) => [party.id, party.displayName]));
  const reversedBy = new Map(reversals.map((row) => [row.reversesEntryId as string, row]));
  return {
    entries: rows.map((row) => {
      const reversal = reversedBy.get(row.id);
      return {
        id: row.id, party: names.get(row.partyId) ?? "Unknown party", partyId: row.partyId, direction: row.direction,
        amountMinor: row.amountMinor.toString(), sourceType: row.sourceType, reference: row.reference,
        action: row.reversesEntryId ? "Reversal" : "Created", actor: row.createdBy, at: row.createdAt.toISOString(),
        reversal: reversal ? { actor: reversal.createdBy, at: reversal.createdAt.toISOString(), reason: reversal.note } : null,
      };
    }),
    parties: parties.map((party) => ({ id: party.id, displayName: party.displayName })),
    threshold: (await reversalThreshold(shop))?.toString() ?? null,
  };
}

// ---- csv exports ---------------------------------------------------------------

export async function exportParties(shop: string) {
  const { parties } = await loadHome(shop, "", null);
  return safeCsv([
    ["party", "kind", "balance_side", "balance_pkr_minor", "archived"],
    ...parties.map((party) => {
      const net = BigInt(party.netMinor);
      return [party.displayName, party.kind, net > 0n ? "YOU_WILL_GET" : net < 0n ? "YOU_WILL_GIVE" : "SETTLED",
        (net < 0n ? -net : net).toString(), party.archivedAt ? "yes" : "no"];
    }),
  ]);
}

export async function exportEntries(shop: string, from: string, to: string, partyId: string | null) {
  const start = parseDay(from, "From date");
  const end = parseDay(to, "To date");
  if (start > end) throw new LedgerInputError("The start date must not be after the end date.");
  const rows = await db.ledgerEntry.findMany({
    where: { shop, ...(partyId ? { partyId } : {}), occurredOn: { gte: day(start), lte: day(end) } },
    orderBy: [{ occurredOn: "asc" }, { createdAt: "asc" }], take: 20_001,
  });
  if (rows.length > 20_000) throw new LedgerInputError("This export has more than 20,000 rows. Choose a shorter date range.");
  const parties = new Map((await db.ledgerParty.findMany({ where: { shop }, select: { id: true, displayName: true } })).map((party) => [party.id, party.displayName]));
  return safeCsv([
    ["date", "party", "direction", "amount_pkr_minor", "method", "reference", "source", "due_on", "reverses_entry", "note", "entered_by", "entry_id"],
    ...rows.map((row) => [isoDay(row.occurredOn), parties.get(row.partyId) ?? "", row.direction, row.amountMinor, row.method,
      row.reference, row.sourceType, row.dueOn ? isoDay(row.dueOn) : "", row.reversesEntryId ?? "", row.note, row.createdBy, row.id]),
  ]);
}
