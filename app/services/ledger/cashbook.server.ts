import type { Prisma } from "@prisma/client";
import db from "../../db.server";
import { safeCsv } from "../finance";
import { LedgerInputError, karachiToday, parseDay } from "./ledger";
import { cashAccounts, cashPosition, dailyCashbook, monthlyCashTotals, openingKey } from "./cashbook";
import type { CashAccountName, CashCategoryName } from "./cashbook";
import type { Actor } from "./ledger.server";
import { cleanText } from "./ledger.server";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const isoDay = (value: Date) => value.toISOString().slice(0, 10);

export async function addCashEntry(actor: Actor, input: {
  account: CashAccountName; direction: "IN" | "OUT"; amountMinor: bigint; category: Exclude<CashCategoryName, "OPENING" | "RIDER_HANDOVER">;
  occurredOn: string; reference: string;
}) {
  await db.cashbookEntry.create({
    data: { shop: actor.shop, ...input, occurredOn: day(input.occurredOn), createdBy: actor.actorId },
  });
  return { message: "Cash book entry recorded." };
}

/**
 * Posts one cash book entry for a record in another module, at most once per (shop, sourceType, sourceId).
 * Call it with the transaction that writes the source record so both exist or neither does.
 * Returns created: false when the source was already posted.
 */
export async function postCashFromSource(tx: Prisma.TransactionClient, input: {
  shop: string; sourceType: string; sourceId: string; account: CashAccountName; direction: "IN" | "OUT";
  amountMinor: bigint; category: Exclude<CashCategoryName, "OPENING">; occurredOn: string; reference: string; createdBy: string;
}) {
  if (input.amountMinor <= 0n) throw new LedgerInputError("A cash book amount must be positive.");
  const { occurredOn, reference, ...rest } = input;
  const created = await tx.cashbookEntry.createManyAndReturn({
    data: [{ ...rest, occurredOn: day(occurredOn), reference: reference.slice(0, 160) }],
    skipDuplicates: true,
  });
  return { created: created.length > 0 };
}

/** The opening balance of an account can be set once. Corrections are made with ordinary entries. */
export async function setOpeningBalance(actor: Actor, input: {
  account: CashAccountName; direction: "IN" | "OUT"; amountMinor: bigint; occurredOn: string;
}) {
  const created = await db.cashbookEntry.createManyAndReturn({
    data: [{
      shop: actor.shop, account: input.account, direction: input.direction, amountMinor: input.amountMinor, category: "OPENING",
      occurredOn: day(input.occurredOn), openingKey: openingKey(input.account), createdBy: actor.actorId,
    }],
    skipDuplicates: true,
  });
  if (!created.length) throw new LedgerInputError("The opening balance for this account is already set. Record a correcting entry instead.");
  return { message: "Opening balance set." };
}

export async function reverseCashEntry(actor: Actor, entryId: string, reason: string) {
  const { shop, actorId } = actor;
  cleanText(reason, "Reason", 300, true);
  const entry = await db.cashbookEntry.findUnique({ where: { shop_id: { shop, id: entryId } } });
  if (!entry) throw new LedgerInputError("Cash book entry not found.");
  if (entry.category === "OPENING") throw new LedgerInputError("An opening balance cannot be reversed.");
  if (entry.reversesId) throw new LedgerInputError("A reversal entry cannot be reversed.");
  if (entry.sourceType) throw new LedgerInputError("This entry was posted by another record, such as a rider handover, and cannot be reversed here.");
  if (entry.ledgerEntryId) throw new LedgerInputError("This entry belongs to a party payment. Reverse it from the party page.");
  const created = await db.cashbookEntry.createManyAndReturn({
    data: [{
      shop, account: entry.account, direction: entry.direction === "IN" ? "OUT" : "IN", amountMinor: entry.amountMinor,
      category: entry.category, occurredOn: day(karachiToday()), reference: `Reversal: ${reason.trim()}`.slice(0, 160),
      reversesId: entry.id, createdBy: actorId,
    }],
    skipDuplicates: true,
  });
  return { message: created.length ? "Entry reversed." : "This entry was already reversed." };
}

async function loadAll(shop: string) {
  const rows = await db.cashbookEntry.findMany({ where: { shop }, orderBy: [{ occurredOn: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
  return rows;
}

export async function loadCashbook(shop: string, accountInput: string | null) {
  const account = (cashAccounts as readonly string[]).includes(accountInput ?? "") ? (accountInput as CashAccountName) : "CASH";
  const rows = await loadAll(shop);
  const like = rows.map((row) => ({ ...row, occurredOn: isoDay(row.occurredOn) }));
  const position = cashPosition(like);
  const hasOpening = new Set(rows.filter((row) => row.category === "OPENING").map((row) => row.account));
  const reversed = new Set(rows.flatMap((row) => (row.reversesId ? [row.reversesId] : [])));
  return {
    account,
    position: Object.fromEntries(Object.entries(position).map(([key, value]) => [key, value.toString()])) as Record<string, string>,
    openingSet: Object.fromEntries(cashAccounts.map((name) => [name, hasOpening.has(name)])) as Record<string, boolean>,
    days: dailyCashbook(like, account).reverse().slice(0, 62).map((entry) => ({
      date: entry.date, openingMinor: entry.openingMinor.toString(), inMinor: entry.inMinor.toString(),
      outMinor: entry.outMinor.toString(), closingMinor: entry.closingMinor.toString(),
    })),
    months: monthlyCashTotals(like).reverse().slice(0, 12).map((month) => ({
      month: month.month, inMinor: month.inMinor.toString(), outMinor: month.outMinor.toString(),
    })),
    entries: rows.filter((row) => row.account === account).reverse().slice(0, 100).map((row) => ({
      id: row.id, direction: row.direction, amountMinor: row.amountMinor.toString(), category: row.category,
      occurredOn: isoDay(row.occurredOn), reference: row.reference, linked: Boolean(row.ledgerEntryId), sourced: Boolean(row.sourceType),
      isReversal: Boolean(row.reversesId), reversed: reversed.has(row.id), isOpening: row.category === "OPENING",
    })),
    today: karachiToday(),
  };
}

export async function exportCashbook(shop: string, from: string, to: string) {
  const start = parseDay(from, "From date");
  const end = parseDay(to, "To date");
  if (start > end) throw new LedgerInputError("The start date must not be after the end date.");
  const rows = (await loadAll(shop)).filter((row) => isoDay(row.occurredOn) >= start && isoDay(row.occurredOn) <= end);
  if (rows.length > 20_000) throw new LedgerInputError("This export has more than 20,000 rows. Choose a shorter date range.");
  return safeCsv([
    ["date", "account", "direction", "amount_pkr_minor", "category", "reference", "ledger_entry_id", "reverses", "entered_by", "entry_id"],
    ...rows.map((row) => [isoDay(row.occurredOn), row.account, row.direction, row.amountMinor, row.category, row.reference,
      row.ledgerEntryId ?? "", row.reversesId ?? "", row.createdBy, row.id]),
  ]);
}
