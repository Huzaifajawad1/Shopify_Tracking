import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import db from "../db.server";
import { FinanceInputError } from "./finance";
import { buildZip } from "./zip";
import { decimalPkr, karachiDay } from "./pos";

const MAX_ROWS = 20_000;
const day = 86_400_000;

/** A money cell: integer minor units printed as a decimal PKR string. */
export type Money = { money: bigint };
export type Cell = string | number | bigint | null | Money;
const money = (minor: bigint): Money => ({ money: minor });
const isMoney = (cell: Cell): cell is Money => typeof cell === "object" && cell !== null;

/** CSV with every cell quoted. Text that could run as a spreadsheet formula is prefixed; money cells are never altered, so negatives stay numbers. */
export function accountantCsv(rows: readonly (readonly Cell[])[]) {
  return rows.map((row) => row.map((cell) => {
    if (isMoney(cell)) return `"${decimalPkr(cell.money)}"`;
    let text = String(cell ?? "");
    if (typeof cell === "string" && (/^[\s\p{Cf}]*[=+@-]/u.test(text) || /^[\t\r\n]/.test(text))) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n") + "\r\n";
}

interface Section { file: string; header: string[]; rows: Cell[][]; totals: Record<string, bigint>; totalColumn: number | null }

function section(file: string, header: string[], rows: Cell[][], sumColumns: Record<string, number>): Section {
  if (rows.length > MAX_ROWS) throw new FinanceInputError(`${file} has more than ${MAX_ROWS} rows. Close a shorter period.`);
  const totals: Record<string, bigint> = {};
  for (const [name, column] of Object.entries(sumColumns)) {
    totals[name] = rows.reduce((sum, row) => sum + (isMoney(row[column]) ? (row[column] as Money).money : 0n), 0n);
  }
  return { file, header, rows, totals, totalColumn: null };
}

function withTotalRow(sec: Section, sumColumns: Record<string, number>) {
  const total: Cell[] = sec.header.map(() => "");
  total[0] = "TOTAL";
  for (const [name, column] of Object.entries(sumColumns)) total[column] = money(sec.totals[name]);
  return accountantCsv([sec.header, ...sec.rows, total]);
}

const FORMAT = `Accountant pack: format

Every CSV has a header row and ends with a TOTAL row. Cells are quoted. Money columns end in _pkr and are decimal rupees with
exactly two decimals (for example 1250.99), computed from integer paisa without floating point. Negative amounts keep a minus sign.
Dates are YYYY-MM-DD in Pakistan time (UTC+5); timestamps are ISO 8601 UTC. Every row carries the id of its source record in the
last column(s), so you can trace it in the app. No buyer names, phones or addresses are included.

Files
  sales_summary.csv          Orders (not cancelled) by day, channel and payment method. Value is the current order total.
  sales_orders.csv           The orders behind the summary, one per row.
  cod_remittances.csv        Courier remittance batches paid out in the period.
  cod_remittance_rows.csv    The per-parcel rows inside those batches.
  bank_credits.csv           Bank credits booked in the period.
  allocations.csv            Bank credit to remittance matches, including reversed ones (reversed rows are marked).
  disputes.csv               Remittance disputes on those batches.
  courier_invoices.csv       Courier invoices whose period ends in the period.
  courier_invoice_payments.csv Payments recorded against those invoices.
  expenses.csv               Expenses dated in the period.
  supplier_payables.csv      Supplier bills (stock receipts) received in the period.
  supplier_payments.csv      Payments to suppliers dated in the period.
  cashbook.csv               Cash book entries dated in the period (all accounts, with reversals).
  finance_close_snapshot.csv The saved period close (amounts in minor units, as stored).
  manifest.csv               Row count, SHA-256 and TOTAL per file, for reconciliation.

Totals
  Cash book: in_pkr minus out_pkr is the net movement; the OPENING category is a starting balance, not movement.
  Remittances: net_pkr total equals the Finance close figures; allocated_pkr counts active allocations only.
Only PKR closes are supported.
`;

/** One ZIP of CSV files for a saved finance close, read in a single consistent snapshot. Throws FinanceInputError when the close is missing. */
export async function buildAccountantPack(shop: string, closeId: string, actorId: string, now = new Date()) {
  return db.$transaction(async (tx) => {
    const close = await tx.financeClose.findFirst({ where: { shop, id: closeId } });
    if (!close) return null;
    if (close.currency !== "PKR") throw new FinanceInputError("The accountant pack supports PKR closes only.");
    const gte = close.from;
    const lte = close.to;
    const range = { gte, lte };
    const start = new Date(`${gte.toISOString().slice(0, 10)}T00:00:00+05:00`);
    const end = new Date(new Date(`${lte.toISOString().slice(0, 10)}T00:00:00+05:00`).getTime() + day);
    const take = MAX_ROWS + 1;
    const d = (value: Date) => value.toISOString().slice(0, 10);

    const [orders, batches, rows, credits, allocations, invoices, expenses, categories, payables, payments, cash] = await Promise.all([
      tx.merchantOrder.findMany({ where: { shop, currency: "PKR", cancelledAt: null, orderDate: { gte: start, lt: end } },
        select: { id: true, name: true, orderDate: true, channel: true, paymentMethod: true, totalMinor: true, locationName: true },
        orderBy: [{ orderDate: "asc" }, { id: "asc" }], take }),
      tx.financeRemittance.findMany({ where: { shop, currency: "PKR", payoutDate: range }, include: { allocations: { where: { reversedAt: null } } },
        orderBy: [{ payoutDate: "asc" }, { id: "asc" }], take }),
      tx.financeRemittanceRow.findMany({ where: { shop, remittance: { currency: "PKR", payoutDate: range } }, include: { remittance: true },
        orderBy: [{ remittanceId: "asc" }, { sourceLine: "asc" }], take }),
      tx.financeBankCredit.findMany({ where: { shop, currency: "PKR", bookedDate: range }, include: { allocations: { where: { reversedAt: null } } },
        orderBy: [{ bookedDate: "asc" }, { id: "asc" }], take }),
      tx.financeAllocation.findMany({ where: { shop, OR: [{ remittance: { currency: "PKR", payoutDate: range } }, { bankCredit: { currency: "PKR", bookedDate: range } }] },
        include: { remittance: true, bankCredit: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take }),
      tx.courierInvoice.findMany({ where: { shop, currency: "PKR", periodEnd: range }, include: { payments: true },
        orderBy: [{ periodEnd: "asc" }, { id: "asc" }], take }),
      tx.expense.findMany({ where: { shop, occurredOn: range }, orderBy: [{ occurredOn: "asc" }, { id: "asc" }], take }),
      tx.expenseCategory.findMany({ where: { shop }, select: { id: true, name: true } }),
      tx.supplierPayable.findMany({ where: { shop, receivedOn: range }, orderBy: [{ receivedOn: "asc" }, { id: "asc" }], take }),
      tx.supplierPayment.findMany({ where: { shop, paidOn: range }, orderBy: [{ paidOn: "asc" }, { id: "asc" }], take }),
      tx.cashbookEntry.findMany({ where: { shop, occurredOn: range }, orderBy: [{ occurredOn: "asc" }, { createdAt: "asc" }, { id: "asc" }], take }),
    ]);
    const disputes = await tx.financeDispute.findMany({ where: { shop, remittanceId: { in: batches.map((batch) => batch.id) } },
      orderBy: [{ openedAt: "asc" }, { id: "asc" }], take });
    const suppliers = await tx.supplier.findMany({ where: { shop }, select: { id: true, name: true } });
    const supplierName = new Map(suppliers.map((row) => [row.id, row.name]));
    const categoryName = new Map(categories.map((row) => [row.id, row.name]));
    const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n);

    const files: { name: string; csv: string; rows: number; totals: Record<string, bigint> }[] = [];
    const add = (sec: Section, sumColumns: Record<string, number>) => {
      files.push({ name: sec.file, csv: withTotalRow(sec, sumColumns), rows: sec.rows.length, totals: sec.totals });
    };

    // Sales summary by day, channel and method.
    if (orders.length > MAX_ROWS) throw new FinanceInputError("sales_orders.csv has more than 20000 rows. Close a shorter period.");
    const groups = new Map<string, { count: number; total: bigint }>();
    for (const order of orders) {
      const key = [karachiDay(order.orderDate), order.channel ?? "UNKNOWN", order.paymentMethod].join("\u0000");
      const group = groups.get(key) ?? { count: 0, total: 0n };
      group.count += 1;
      group.total += order.totalMinor;
      groups.set(key, group);
    }
    const summaryRows: Cell[][] = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, group]) => {
      const [date, channel, method] = key.split("\u0000");
      return [date, channel, method, group.count, money(group.total)];
    });
    const summary = section("sales_summary.csv", ["date", "channel", "payment_method", "orders", "order_value_pkr"], summaryRows, { value: 4 });
    files.push({
      name: summary.file, rows: summaryRows.length, totals: summary.totals,
      csv: accountantCsv([summary.header, ...summaryRows, ["TOTAL", "", "", orders.length, money(summary.totals.value)]]),
    });
    add(section("sales_orders.csv", ["order", "date", "channel", "payment_method", "location", "order_value_pkr", "order_id"],
      orders.map((order) => [order.name, karachiDay(order.orderDate), order.channel ?? "UNKNOWN", order.paymentMethod, order.locationName ?? "", money(order.totalMinor), order.id]),
      { value: 5 }), { value: 5 });

    const allocated = (list: { amountMinor: bigint }[]) => sum(list.map((row) => row.amountMinor));
    add(section("cod_remittances.csv", ["payout_date", "courier_account", "batch_reference", "payout_reference", "net_pkr", "allocated_pkr", "remaining_pkr", "remittance_id"],
      batches.map((batch) => [d(batch.payoutDate), batch.accountId, batch.batchReference, batch.payoutReference ?? "", money(batch.netMinor),
        money(allocated(batch.allocations)), money(batch.netMinor - allocated(batch.allocations)), batch.id]), { net: 4, allocated: 5, remaining: 6 }),
    { net: 4, allocated: 5, remaining: 6 });
    add(section("cod_remittance_rows.csv", ["payout_date", "batch_reference", "tracking_number", "collected_pkr", "freight_pkr", "fees_pkr", "income_withholding_pkr",
      "sales_withholding_pkr", "service_tax_pkr", "adjustment_pkr", "net_pkr", "row_id", "remittance_id"],
      rows.map((row) => [d(row.remittance.payoutDate), row.remittance.batchReference, row.trackingNumber, money(row.collectedMinor), money(row.freightMinor),
        money(row.feesMinor), money(row.incomeWithholdingMinor), money(row.salesWithholdingMinor), money(row.serviceTaxMinor), money(row.adjustmentMinor),
        money(row.netMinor), row.id, row.remittanceId]), { collected: 3, net: 10 }), { collected: 3, net: 10 });
    add(section("bank_credits.csv", ["booked_date", "bank", "credit_reference", "payout_reference", "amount_pkr", "allocated_pkr", "unallocated_pkr", "credit_id"],
      credits.map((credit) => [d(credit.bookedDate), credit.bankLabel, credit.creditReference, credit.payoutReference ?? "", money(credit.amountMinor),
        money(allocated(credit.allocations)), money(credit.amountMinor - allocated(credit.allocations)), credit.id]), { amount: 4, allocated: 5 }),
    { amount: 4, allocated: 5 });
    add(section("allocations.csv", ["created_at", "status", "method", "amount_pkr", "bank", "credit_reference", "batch_reference", "note", "allocation_id", "credit_id", "remittance_id"],
      allocations.map((row) => [row.createdAt.toISOString(), row.reversedAt ? "REVERSED" : "ACTIVE", row.method, money(row.amountMinor), row.bankCredit.bankLabel,
        row.bankCredit.creditReference, row.remittance.batchReference, row.note, row.id, row.bankCreditId, row.remittanceId]), { amount: 3 }), { amount: 3 });
    add(section("disputes.csv", ["opened_at", "status", "reference", "reason", "resolution", "dispute_id", "remittance_id"],
      disputes.map((row) => [row.openedAt.toISOString(), row.resolvedAt ? "RESOLVED" : "OPEN", row.reference, row.reason, row.resolution ?? "", row.id, row.remittanceId]), {}), {});
    add(section("courier_invoices.csv", ["period_start", "period_end", "provider", "invoice_number", "status", "gross_cod_pkr", "delivery_charges_pkr", "return_charges_pkr",
      "tax_pkr", "other_deductions_pkr", "net_payable_pkr", "paid_pkr", "invoice_id"],
      invoices.map((row) => [d(row.periodStart), d(row.periodEnd), row.provider, row.invoiceNumber, row.status, money(row.grossCodMinor), money(row.deliveryChargesMinor),
        money(row.returnChargesMinor), money(row.taxMinor), money(row.otherDeductionsMinor), money(row.netPayableMinor), money(allocated(row.payments)), row.id]),
      { gross: 5, delivery: 6, returns: 7, tax: 8, other: 9, net: 10, paid: 11 }), { gross: 5, delivery: 6, returns: 7, tax: 8, other: 9, net: 10, paid: 11 });
    add(section("courier_invoice_payments.csv", ["paid_on", "invoice_number", "reference", "amount_pkr", "bank_credit_id", "payment_id", "invoice_id"],
      invoices.flatMap((invoice) => invoice.payments.map((row) => [d(row.paidOn), invoice.invoiceNumber, row.reference, money(row.amountMinor), row.bankTransactionId ?? "", row.id, invoice.id])),
      { amount: 3 }), { amount: 3 });
    add(section("expenses.csv", ["date", "category", "account", "note", "amount_pkr", "expense_id"],
      expenses.map((row) => [d(row.occurredOn), categoryName.get(row.categoryId) ?? "Unknown", row.account, row.note, money(row.amountMinor), row.id]), { amount: 4 }), { amount: 4 });
    add(section("supplier_payables.csv", ["received_on", "due_on", "supplier", "amount_pkr", "payable_id", "purchase_order_id", "receipt_id"],
      payables.map((row) => [d(row.receivedOn), row.dueOn ? d(row.dueOn) : "", supplierName.get(row.supplierId) ?? "Unknown", money(row.amountMinor), row.id, row.purchaseOrderId, row.receiptId]),
      { amount: 3 }), { amount: 3 });
    add(section("supplier_payments.csv", ["paid_on", "supplier", "method", "reference", "amount_pkr", "payment_id"],
      payments.map((row) => [d(row.paidOn), supplierName.get(row.supplierId) ?? "Unknown", row.method, row.reference, money(row.amountMinor), row.id]), { amount: 4 }), { amount: 4 });
    const cashSection = section("cashbook.csv", ["date", "account", "category", "in_pkr", "out_pkr", "reference", "source_type", "source_id", "reverses", "entry_id"],
      cash.map((row) => [d(row.occurredOn), row.account, row.category, row.direction === "IN" ? money(row.amountMinor) : money(0n), row.direction === "OUT" ? money(row.amountMinor) : money(0n),
        row.reference, row.sourceType ?? "", row.sourceId ?? "", row.reversesId ?? "", row.id]), { in: 3, out: 4 });
    add(cashSection, { in: 3, out: 4 });

    files.push({ name: "finance_close_snapshot.csv", csv: close.snapshotCsv, rows: close.snapshotCsv.trim().split("\r\n").length - 1, totals: {} });
    const manifest = accountantCsv([
      ["file", "rows", "sha256", "total_pkr"],
      ...files.map((file) => [file.name, file.rows, createHash("sha256").update(file.csv).digest("hex"),
        Object.keys(file.totals).length ? Object.entries(file.totals).map(([key, value]) => `${key}=${decimalPkr(value)}`).join(";") : ""]),
    ]);
    const entries = [
      { name: "README.txt", data: Buffer.from(FORMAT, "utf8") },
      ...files.map((file) => ({ name: file.name, data: Buffer.from(file.csv, "utf8") })),
      { name: "manifest.csv", data: Buffer.from(manifest, "utf8") },
    ];
    const zip = buildZip(entries, now);
    await tx.financeAudit.create({ data: { shop, actorId, action: "ACCOUNTANT_EXPORT", referenceId: close.id,
      details: { from: d(gte), through: d(lte), zipSha256: createHash("sha256").update(zip).digest("hex"), files: files.length } } });
    return { zip, filename: `accountant-pack-${d(gte)}-${d(lte)}-PKR.zip`, files };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
}
