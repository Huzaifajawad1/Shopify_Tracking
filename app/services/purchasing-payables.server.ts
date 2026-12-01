import type { Prisma } from "@prisma/client";
import db from "../db.server";
import { postCashFromSource } from "./ledger/cashbook.server";
import { LedgerInputError, karachiToday } from "./ledger/ledger";
import type { Actor } from "./ledger/ledger.server";
import { openPayables, payableDueOn, receiptPayableMinor } from "./purchasing-payables";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const isoDay = (value: Date) => value.toISOString().slice(0, 10);

/**
 * Creates the payable for one receipt inside the receipt's transaction. Unique on (shop, receiptId), so a replay is a no-op.
 * Lines without a unit cost add nothing; a receipt with no known cost creates no payable.
 */
export async function createReceiptPayable(tx: Prisma.TransactionClient, input: {
  shop: string; supplierId: string; purchaseOrderId: string; receiptId: string; receivedAt: Date; termsDays: number | null;
  lines: { quantity: number; unitCostMinor: bigint | null }[];
}) {
  const amountMinor = receiptPayableMinor(input.lines);
  if (amountMinor <= 0n) return { created: false, amountMinor };
  const receivedOn = karachiToday(input.receivedAt);
  const dueOn = payableDueOn(receivedOn, input.termsDays);
  const created = await tx.supplierPayable.createManyAndReturn({
    data: [{
      shop: input.shop, supplierId: input.supplierId, purchaseOrderId: input.purchaseOrderId, receiptId: input.receiptId,
      amountMinor, receivedOn: day(receivedOn), dueOn: dueOn ? day(dueOn) : null,
    }],
    skipDuplicates: true,
  });
  return { created: created.length > 0, amountMinor };
}

export async function supplierPayableState(client: Prisma.TransactionClient | typeof db, shop: string, supplierId: string, today = karachiToday()) {
  const [payables, paid] = await Promise.all([
    client.supplierPayable.findMany({ where: { shop, supplierId }, select: { id: true, amountMinor: true, receivedOn: true, dueOn: true } }),
    client.supplierPayment.aggregate({ where: { shop, supplierId }, _sum: { amountMinor: true } }),
  ]);
  const billedMinor = payables.reduce((sum, bill) => sum + bill.amountMinor, 0n);
  const paidMinor = paid._sum.amountMinor ?? 0n;
  const state = openPayables(
    payables.map((bill) => ({ id: bill.id, amountMinor: bill.amountMinor, receivedOn: isoDay(bill.receivedOn), dueOn: bill.dueOn ? isoDay(bill.dueOn) : null })),
    paidMinor, today,
  );
  return { billedMinor, paidMinor, ...state };
}

/** Balances for every supplier with activity. Used by the purchasing page and the payables report. */
export async function supplierBalances(shop: string, today = karachiToday()) {
  const [payables, payments, suppliers] = await Promise.all([
    db.supplierPayable.findMany({ where: { shop }, select: { id: true, supplierId: true, amountMinor: true, receivedOn: true, dueOn: true } }),
    db.supplierPayment.groupBy({ by: ["supplierId"], where: { shop }, _sum: { amountMinor: true } }),
    db.supplier.findMany({ where: { shop }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const paidBy = new Map(payments.map((row) => [row.supplierId, row._sum.amountMinor ?? 0n]));
  return suppliers.map((supplier) => {
    const bills = payables.filter((bill) => bill.supplierId === supplier.id);
    const paidMinor = paidBy.get(supplier.id) ?? 0n;
    const state = openPayables(
      bills.map((bill) => ({ id: bill.id, amountMinor: bill.amountMinor, receivedOn: isoDay(bill.receivedOn), dueOn: bill.dueOn ? isoDay(bill.dueOn) : null })),
      paidMinor, today,
    );
    return {
      supplierId: supplier.id, name: supplier.name, billedMinor: bills.reduce((sum, bill) => sum + bill.amountMinor, 0n), paidMinor,
      outstandingMinor: state.outstandingMinor, advanceMinor: state.advanceMinor,
      overdueMinor: state.open.filter((bill) => bill.daysOverdue > 0).reduce((sum, bill) => sum + bill.openMinor, 0n),
      nextDueOn: state.open.map((bill) => bill.dueOn).filter((due): due is string => Boolean(due)).sort()[0] ?? null,
    };
  });
}

/**
 * Records a supplier payment and posts one OUT to the cash book for it. `nonce` comes from the form, so a retry
 * returns the first result and posts nothing more. A payment may not exceed what is owed.
 */
export async function recordSupplierPayment(actor: Actor, input: {
  supplierId: string; amountMinor: bigint; paidOn: string; method: "CASH" | "BANK" | "WALLET"; reference: string; nonce: string;
}) {
  const { shop, actorId } = actor;
  if (!/^[A-Za-z0-9-]{8,64}$/.test(input.nonce)) throw new LedgerInputError("This form expired. Reload the page and try again.");
  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Supplier" WHERE shop = ${shop} AND id = ${input.supplierId} FOR UPDATE`;
    if (!locked.length) throw new LedgerInputError("Supplier not found.");
    const repeat = await tx.supplierPayment.findUnique({ where: { shop_nonce: { shop, nonce: input.nonce } }, select: { id: true } });
    if (repeat) return { message: "This supplier payment was already recorded." };
    const state = await supplierPayableState(tx, shop, input.supplierId);
    if (input.amountMinor > state.outstandingMinor) throw new LedgerInputError("The payment is more than the amount owed to this supplier.");
    const payment = await tx.supplierPayment.create({
      data: {
        shop, supplierId: input.supplierId, amountMinor: input.amountMinor, paidOn: day(input.paidOn), method: input.method,
        reference: input.reference.slice(0, 160), nonce: input.nonce, createdBy: actorId,
      },
      select: { id: true },
    });
    await postCashFromSource(tx, {
      shop, sourceType: "SUPPLIER_PAYMENT", sourceId: payment.id, account: input.method, direction: "OUT", amountMinor: input.amountMinor,
      category: "SUPPLIER_PAYMENT", occurredOn: input.paidOn, reference: input.reference || "Supplier payment", createdBy: actorId,
    });
    return { message: "Supplier payment recorded." };
  });
}
