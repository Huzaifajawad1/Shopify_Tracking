import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logShopFailure, rotateShops } from "./rotation.server";
import db from "../db.server";
import { postCashFromSource } from "./ledger/cashbook.server";
import { LedgerInputError, karachiToday } from "./ledger/ledger";
import type { Actor } from "./ledger/ledger.server";
import { nonceKey } from "./ledger/ledger.server";
import { categoryName, defaultExpenseCategories, dueRecurringPeriods, validateAttachment } from "./expenses";

type Tx = Prisma.TransactionClient;
type Account = "CASH" | "BANK" | "WALLET";
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

export async function ensureDefaultCategories(shop: string) {
  await db.expenseCategory.createMany({
    data: defaultExpenseCategories.map((name) => ({ shop, name, nameKey: name.toLowerCase() })),
    skipDuplicates: true,
  });
}

export async function addExpenseCategory(shop: string, rawName: unknown) {
  const { name, nameKey } = categoryName(rawName);
  const created = await db.expenseCategory.createManyAndReturn({ data: [{ shop, name, nameKey }], skipDuplicates: true });
  if (created.length) return { message: "Category added." };
  // A hidden category with this name comes back instead of failing.
  const revived = await db.expenseCategory.updateMany({ where: { shop, nameKey, archivedAt: { not: null } }, data: { archivedAt: null } });
  if (revived.count) return { message: "Category restored." };
  throw new LedgerInputError("A category with this name already exists.");
}

/** Categories are hidden, never deleted, so old expenses keep their label. */
export async function setExpenseCategoryArchived(shop: string, id: string, archived: boolean) {
  const result = await db.expenseCategory.updateMany({ where: { shop, id }, data: { archivedAt: archived ? new Date() : null } });
  if (!result.count) throw new LedgerInputError("Category not found.");
  return { message: archived ? "Category hidden." : "Category restored." };
}

async function postExpense(tx: Tx, expense: { id: string; shop: string; amountMinor: bigint; account: Account; occurredOn: string; note: string; createdBy: string }, label: string) {
  await postCashFromSource(tx, {
    shop: expense.shop, sourceType: "EXPENSE", sourceId: expense.id, account: expense.account, direction: "OUT",
    amountMinor: expense.amountMinor, category: "EXPENSE", occurredOn: expense.occurredOn,
    reference: `${label}${expense.note ? `: ${expense.note}` : ""}`, createdBy: expense.createdBy,
  });
}

export async function addExpense(actor: Actor, input: {
  categoryId: string; amountMinor: bigint; occurredOn: string; account: Account; note: string; nonce: unknown;
  attachment: Uint8Array | null;
}) {
  const { shop, actorId } = actor;
  const nonce = nonceKey(input.nonce);
  const note = input.note.trim().replace(/\s+/g, " ");
  if (note.length > 300) throw new LedgerInputError("The note must be at most 300 characters.");
  const attachment = input.attachment ? { bytes: input.attachment, ...validateAttachment(input.attachment) } : null;
  return db.$transaction(async (tx) => {
    const category = await tx.expenseCategory.findUnique({ where: { shop_id: { shop, id: input.categoryId } }, select: { name: true, archivedAt: true } });
    if (!category || category.archivedAt) throw new LedgerInputError("Choose an expense category.");
    const [expense] = await tx.expense.createManyAndReturn({
      data: [{ shop, categoryId: input.categoryId, amountMinor: input.amountMinor, occurredOn: day(input.occurredOn), account: input.account, note, nonce, createdBy: actorId }],
      skipDuplicates: true,
    });
    if (!expense) return { message: "This expense was already recorded." };
    if (attachment) {
      await tx.expenseAttachment.create({
        data: {
          shop, expenseId: expense.id, contentType: attachment.contentType, byteSize: attachment.bytes.byteLength,
          sha256: createHash("sha256").update(attachment.bytes).digest("hex"), data: Buffer.from(attachment.bytes),
        },
      });
    }
    await postExpense(tx, { id: expense.id, shop, amountMinor: input.amountMinor, account: input.account, occurredOn: input.occurredOn, note, createdBy: actorId }, category.name);
    return { message: "Expense recorded and posted to the cash book." };
  });
}

export async function readExpenseAttachment(shop: string, expenseId: string) {
  return db.expenseAttachment.findUnique({
    where: { shop_expenseId: { shop, expenseId } }, select: { contentType: true, data: true, sha256: true, byteSize: true },
  });
}

export async function addRecurringExpense(actor: Actor, input: {
  categoryId: string; amountMinor: bigint; account: Account; dayOfMonth: number; startMonth: string; note: string;
}) {
  const category = await db.expenseCategory.findUnique({ where: { shop_id: { shop: actor.shop, id: input.categoryId } }, select: { archivedAt: true } });
  if (!category || category.archivedAt) throw new LedgerInputError("Choose an expense category.");
  if (input.note.length > 300) throw new LedgerInputError("The note must be at most 300 characters.");
  await db.recurringExpense.create({ data: { shop: actor.shop, ...input, createdBy: actor.actorId } });
  const generated = await generateRecurringExpenses(actor.shop);
  return { message: `Recurring expense saved. ${generated} due expense${generated === 1 ? "" : "s"} posted.` };
}

export async function endRecurringExpense(shop: string, id: string) {
  const result = await db.recurringExpense.updateMany({ where: { shop, id, endedAt: null }, data: { endedAt: new Date() } });
  if (!result.count) throw new LedgerInputError("Recurring expense not found.");
  return { message: "Recurring expense stopped. Entries already posted stay in the book." };
}

/**
 * Posts every recurring expense that has fallen due for one shop. Safe to call from the worker on a timer and from
 * several processes at once: each (shop, recurringId, month) is unique, and the cash book posting happens only for the
 * process that created the expense row. Returns how many expenses were created.
 */
export async function generateRecurringExpenses(shop: string, now = new Date()) {
  const today = karachiToday(now);
  const recurring = await db.recurringExpense.findMany({ where: { shop } });
  let created = 0;
  for (const item of recurring) {
    const endedOn = item.endedAt ? karachiToday(item.endedAt) : null;
    const category = await db.expenseCategory.findUnique({ where: { shop_id: { shop, id: item.categoryId } }, select: { name: true } });
    for (const { period, occurredOn } of dueRecurringPeriods(item.startMonth, item.dayOfMonth, today, endedOn)) {
      const made = await db.$transaction(async (tx) => {
        const [expense] = await tx.expense.createManyAndReturn({
          data: [{
            shop, categoryId: item.categoryId, amountMinor: item.amountMinor, occurredOn: day(occurredOn), account: item.account,
            note: item.note, recurringId: item.id, period, createdBy: "system:recurring",
          }],
          skipDuplicates: true,
        });
        if (!expense) return false;
        await postExpense(tx, { id: expense.id, shop, amountMinor: item.amountMinor, account: item.account, occurredOn, note: item.note, createdBy: "system:recurring" }, `${category?.name ?? "Recurring"} (recurring)`);
        return true;
      });
      if (made) created += 1;
    }
  }
  return created;
}

/** Worker hook: generates due recurring expenses for every shop that has an active schedule. */
export async function generateAllRecurringExpenses(now = new Date(), scope: { shops?: string[] } = {}) {
  // `scope.shops` limits the sweep to those shops (tests sharing a database); the worker passes none and sweeps every shop.
  const shops = await db.recurringExpense.findMany({
    where: { endedAt: null, ...(scope.shops ? { shop: { in: scope.shops } } : {}) }, distinct: ["shop"], select: { shop: true },
  });
  let created = 0;
  // One failing shop must not stop the rest; rotation keeps the same shop from always going first.
  for (const { shop } of rotateShops("recurring-expenses", shops, (row) => row.shop)) {
    try { created += await generateRecurringExpenses(shop, now); } catch (error) { logShopFailure("Recurring expenses", error); }
  }
  return created;
}

export async function loadExpenses(shop: string, filter: { from: string | null; to: string | null; categoryId: string | null }) {
  await ensureDefaultCategories(shop);
  const where: Prisma.ExpenseWhereInput = {
    shop,
    ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
    ...(filter.from || filter.to ? { occurredOn: { ...(filter.from ? { gte: day(filter.from) } : {}), ...(filter.to ? { lte: day(filter.to) } : {}) } } : {}),
  };
  const [categories, expenses, recurring, attachments, total] = await Promise.all([
    db.expenseCategory.findMany({ where: { shop }, orderBy: { name: "asc" } }),
    db.expense.findMany({ where, orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }], take: 200 }),
    db.recurringExpense.findMany({ where: { shop, endedAt: null }, orderBy: { createdAt: "asc" } }),
    db.expenseAttachment.findMany({ where: { shop }, select: { expenseId: true, contentType: true } }),
    db.expense.aggregate({ where, _sum: { amountMinor: true } }),
  ]);
  const attached = new Map(attachments.map((row) => [row.expenseId, row.contentType]));
  return { categories, expenses, recurring, attached, totalMinor: total._sum.amountMinor ?? 0n };
}
