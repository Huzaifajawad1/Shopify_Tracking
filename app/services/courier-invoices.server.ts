import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import db from "../db.server";
import { serializableTransaction } from "./serializable.server";
import { recordFinanceAudit } from "./finance.server";
import { safeCsv } from "./finance";
import { freightCheckForInvoice } from "./courier-invoices-rate-card.server";
import {
  AGING_BUCKETS,
  CourierInvoiceError,
  agingBucket,
  assertPaymentAllowed,
  classifyLines,
  findNotInvoiced,
  invoiceFingerprint,
  parseInvoiceCsv,
  parseIsoDate,
  parseRupeesToMinor,
  paymentDerivedStatus,
  reconcileHeader,
  HEADER_FIELDS,
  type AgingBucket, type ClassifiedLine, type InvoiceHeader, type InvoiceLineInput, type Reconciliation, type ShipmentRef,
} from "./courier-invoices";

type Tx = Prisma.TransactionClient;
type Actor = { shop: string; actorId: string };

const POSTED_STATES = ["POSTED", "PARTIALLY_PAID", "PAID", "DISPUTED"];

export interface InvoiceFormInput {
  accountId: string;
  invoiceNumber: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  header: Record<keyof InvoiceHeader, string>;
}

export { HEADER_FIELDS };

function sha256(text: string) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function parseHeaderForm(raw: Record<keyof InvoiceHeader, string>): InvoiceHeader {
  const labels: Record<keyof InvoiceHeader, string> = {
    grossCodMinor: "Gross COD collected", deliveryChargesMinor: "Delivery charges", returnChargesMinor: "Return charges",
    taxMinor: "GST/tax", otherDeductionsMinor: "Other deductions", netPayableMinor: "Net payable",
  };
  const parsed = {} as InvoiceHeader;
  for (const key of HEADER_FIELDS) parsed[key] = parseRupeesToMinor(raw[key] === "" && key === "otherDeductionsMinor" ? "0" : raw[key], labels[key]);
  return parsed;
}

function validateInput(input: InvoiceFormInput) {
  const invoiceNumber = input.invoiceNumber.trim();
  if (!invoiceNumber || invoiceNumber.length > 120 || /[\p{Cc}\p{Cf}]/u.test(invoiceNumber)) {
    throw new CourierInvoiceError("Invoice number must contain 1-120 visible characters.");
  }
  if (!/^[A-Z]{3}$/.test(input.currency)) throw new CourierInvoiceError("Currency must be a three-letter uppercase code.");
  const periodStart = parseIsoDate(input.periodStart, "Period start");
  const periodEnd = parseIsoDate(input.periodEnd, "Period end");
  if (periodEnd < periodStart) throw new CourierInvoiceError("Period end must not be before period start.");
  return { invoiceNumber, periodStart, periodEnd, header: parseHeaderForm(input.header) };
}

async function loadMatchContext(tx: Tx, shop: string, accountId: string, trackings: string[], excludeInvoiceId: string | null) {
  const shipments = await tx.shipment.findMany({
    where: { shop, accountId, trackingNumber: { in: trackings } },
    select: { id: true, trackingNumber: true, codMinor: true, currency: true, orderId: true },
  });
  const orders = await tx.merchantOrder.findMany({
    where: { shop, id: { in: shipments.map((shipment) => shipment.orderId) } }, select: { id: true, name: true },
  });
  const names = new Map(orders.map((order) => [order.id, order.name]));
  const shipmentMap = new Map<string, ShipmentRef>(shipments.map((shipment) => [
    shipment.trackingNumber, { id: shipment.id, codMinor: shipment.codMinor, currency: shipment.currency, orderName: names.get(shipment.orderId) ?? null },
  ]));
  const others = await tx.courierInvoiceLine.findMany({
    where: { shop, accountId, trackingNumber: { in: trackings }, ...(excludeInvoiceId ? { invoiceId: { not: excludeInvoiceId } } : {}) },
    select: { trackingNumber: true, invoiceId: true },
  });
  const invoices = await tx.courierInvoice.findMany({
    where: { shop, id: { in: [...new Set(others.map((line) => line.invoiceId))] }, status: { in: POSTED_STATES } },
    select: { id: true, invoiceNumber: true },
  });
  const numbers = new Map(invoices.map((invoice) => [invoice.id, invoice.invoiceNumber]));
  const postedElsewhere = new Map<string, string>();
  for (const line of others) {
    const number = numbers.get(line.invoiceId);
    if (number) postedElsewhere.set(line.trackingNumber, number);
  }
  return { shipmentMap, postedElsewhere };
}

async function requireAccount(tx: Tx, shop: string, accountId: string) {
  const account = await tx.courierAccount.findFirst({ where: { shop, id: accountId } });
  if (!account) throw new CourierInvoiceError("Choose a courier account in this store.");
  return account;
}

export interface InvoicePreview {
  checksum: string;
  currency: string;
  header: Record<keyof InvoiceHeader, string>;
  reconciliation: { balanced: boolean; differenceMinor: string; differences: Record<string, string> };
  counts: Record<string, number>;
  lines: { sourceLine: number; trackingNumber: string; codMinor: string; lineStatus: string; note: string | null }[];
  existing: { id: string; status: string; sameContent: boolean } | null;
}

function serializeRecon(recon: Reconciliation) {
  return {
    balanced: recon.balanced, differenceMinor: recon.differenceMinor.toString(),
    differences: Object.fromEntries(Object.entries(recon.differences).map(([key, value]) => [key, value.toString()])),
  };
}

async function prepare(tx: Tx, shop: string, input: InvoiceFormInput, csv: string) {
  const valid = validateInput(input);
  const account = await requireAccount(tx, shop, input.accountId);
  const lines = parseInvoiceCsv(csv);
  const checksum = sha256(invoiceFingerprint(input.accountId, valid.invoiceNumber, input.currency, input.periodStart, input.periodEnd, valid.header, lines));
  const existing = await tx.courierInvoice.findUnique({
    where: { shop_accountId_invoiceNumber: { shop, accountId: input.accountId, invoiceNumber: valid.invoiceNumber } },
  });
  const { shipmentMap, postedElsewhere } = await loadMatchContext(tx, shop, input.accountId, lines.map((line) => line.trackingNumber), existing?.id ?? null);
  const classified = classifyLines(lines, shipmentMap, postedElsewhere, input.currency);
  return { ...valid, account, lines, classified, checksum, existing, reconciliation: reconcileHeader(valid.header, lines) };
}

export async function previewInvoiceImport(actor: Actor, input: InvoiceFormInput, csv: string): Promise<InvoicePreview> {
  return serializableTransaction(async (tx) => {
    const prepared = await prepare(tx, actor.shop, input, csv);
    const counts: Record<string, number> = {};
    for (const line of prepared.classified) counts[line.lineStatus] = (counts[line.lineStatus] ?? 0) + 1;
    return {
      checksum: prepared.checksum,
      currency: input.currency,
      header: Object.fromEntries(HEADER_FIELDS.map((key) => [key, prepared.header[key].toString()])) as Record<keyof InvoiceHeader, string>,
      reconciliation: serializeRecon(prepared.reconciliation),
      counts,
      lines: prepared.classified.slice(0, 200).map((line) => ({
        sourceLine: line.sourceLine, trackingNumber: line.trackingNumber, codMinor: line.codMinor.toString(), lineStatus: line.lineStatus, note: line.note,
      })),
      existing: prepared.existing
        ? { id: prepared.existing.id, status: prepared.existing.status, sameContent: prepared.existing.sourceChecksum === prepared.checksum } : null,
    };
  });
}

export async function confirmInvoiceImport(actor: Actor, input: InvoiceFormInput, csv: string, expectedChecksum: string) {
  return serializableTransaction(async (tx) => {
    const prepared = await prepare(tx, actor.shop, input, csv);
    if (prepared.checksum !== expectedChecksum) {
      throw new CourierInvoiceError("The file or invoice details changed since the preview. Preview the import again.");
    }
    if (prepared.existing) {
      if (prepared.existing.sourceChecksum !== prepared.checksum) {
        throw new CourierInvoiceError(`Invoice ${prepared.invoiceNumber} was already imported with different details. Use a new invoice number for a correction.`);
      }
      return { invoiceId: prepared.existing.id, status: prepared.existing.status, created: false };
    }
    const id = randomUUID();
    const status = prepared.reconciliation.balanced ? "POSTED" : "DRAFT";
    await tx.courierInvoice.create({ data: {
      id, shop: actor.shop, accountId: input.accountId, provider: prepared.account.provider, invoiceNumber: prepared.invoiceNumber,
      periodStart: prepared.periodStart, periodEnd: prepared.periodEnd, currency: input.currency, ...prepared.header,
      differenceMinor: prepared.reconciliation.differenceMinor, sourceChecksum: prepared.checksum, status, createdBy: actor.actorId,
    } });
    await tx.courierInvoiceLine.createMany({ data: prepared.classified.map((line) => ({
      shop: actor.shop, invoiceId: id, accountId: input.accountId, trackingNumber: line.trackingNumber, shipmentId: line.shipmentId,
      orderName: line.orderName, codMinor: line.codMinor, deliveryChargeMinor: line.deliveryChargeMinor, returnChargeMinor: line.returnChargeMinor,
      taxMinor: line.taxMinor, lineStatus: line.lineStatus, note: line.note, sourceLine: line.sourceLine,
    })) });
    await recordFinanceAudit(tx, actor, "courier_invoice.import", id, {
      invoiceNumber: prepared.invoiceNumber, checksum: prepared.checksum, status, lines: prepared.lines.length,
      differenceMinor: prepared.reconciliation.differenceMinor.toString(),
    });
    return { invoiceId: id, status, created: true };
  });
}

async function invoiceTotals(tx: Tx, shop: string, invoiceId: string) {
  const lines = await tx.courierInvoiceLine.findMany({ where: { shop, invoiceId } });
  const inputs: InvoiceLineInput[] = lines.map((line) => ({
    sourceLine: line.sourceLine, trackingNumber: line.trackingNumber, codMinor: line.codMinor,
    deliveryChargeMinor: line.deliveryChargeMinor, returnChargeMinor: line.returnChargeMinor, taxMinor: line.taxMinor,
  }));
  return { lines, inputs };
}

async function paidTotal(tx: Tx, shop: string, invoiceId: string) {
  const sum = await tx.courierInvoicePayment.aggregate({ where: { shop, invoiceId }, _sum: { amountMinor: true } });
  return sum._sum.amountMinor ?? 0n;
}

async function loadInvoice(tx: Tx, shop: string, id: string) {
  const invoice = await tx.courierInvoice.findFirst({ where: { shop, id } });
  if (!invoice) throw new CourierInvoiceError("Invoice not found in this store.");
  return invoice;
}

function headerOf(invoice: InvoiceHeader): InvoiceHeader {
  return {
    grossCodMinor: invoice.grossCodMinor, deliveryChargesMinor: invoice.deliveryChargesMinor, returnChargesMinor: invoice.returnChargesMinor,
    taxMinor: invoice.taxMinor, otherDeductionsMinor: invoice.otherDeductionsMinor, netPayableMinor: invoice.netPayableMinor,
  };
}

/** Correct header totals of a DRAFT invoice; posts it when the lines now reconcile. */
export async function updateDraftHeader(actor: Actor, invoiceId: string, raw: Record<keyof InvoiceHeader, string>) {
  return serializableTransaction(async (tx) => {
    const invoice = await loadInvoice(tx, actor.shop, invoiceId);
    if (invoice.status !== "DRAFT") throw new CourierInvoiceError("Only a draft invoice can have its header changed.");
    const header = parseHeaderForm(raw);
    const { inputs } = await invoiceTotals(tx, actor.shop, invoiceId);
    const recon = reconcileHeader(header, inputs);
    await tx.courierInvoice.update({ where: { id: invoiceId }, data: { ...header, differenceMinor: recon.differenceMinor } });
    await recordFinanceAudit(tx, actor, "courier_invoice.header", invoiceId, {
      differenceMinor: recon.differenceMinor.toString(), balanced: recon.balanced,
    });
    return { balanced: recon.balanced };
  });
}

/** Post a reconciled draft. Line flags are recomputed so duplicates against newly posted invoices show up. */
export async function postInvoice(actor: Actor, invoiceId: string) {
  return serializableTransaction(async (tx) => {
    const invoice = await loadInvoice(tx, actor.shop, invoiceId);
    if (invoice.status !== "DRAFT") throw new CourierInvoiceError("Only a draft invoice can be posted.");
    const { inputs } = await invoiceTotals(tx, actor.shop, invoiceId);
    const recon = reconcileHeader(headerOf(invoice), inputs);
    if (!recon.balanced) throw new CourierInvoiceError(`The lines differ from the header by ${recon.differenceMinor} minor units. Correct the header first.`);
    const { shipmentMap, postedElsewhere } = await loadMatchContext(tx, actor.shop, invoice.accountId, inputs.map((line) => line.trackingNumber), invoiceId);
    const classified = classifyLines(inputs, shipmentMap, postedElsewhere, invoice.currency);
    for (const line of classified) {
      await tx.courierInvoiceLine.update({
        where: { shop_invoiceId_trackingNumber: { shop: actor.shop, invoiceId, trackingNumber: line.trackingNumber } },
        data: { lineStatus: line.lineStatus, note: line.note, shipmentId: line.shipmentId, orderName: line.orderName },
      });
    }
    const paid = await paidTotal(tx, actor.shop, invoiceId);
    await tx.courierInvoice.update({ where: { id: invoiceId }, data: { status: paymentDerivedStatus(invoice.netPayableMinor, paid, false), differenceMinor: 0n } });
    await recordFinanceAudit(tx, actor, "courier_invoice.post", invoiceId, { invoiceNumber: invoice.invoiceNumber });
    return { ok: true };
  });
}

export interface PaymentInput {
  invoiceId: string;
  paidOn: string;
  amount: string;
  reference: string;
  bankTransactionId: string | null;
}

export async function recordInvoicePayment(actor: Actor, input: PaymentInput) {
  const reference = input.reference.trim();
  if (!reference || reference.length > 120 || /[\p{Cc}\p{Cf}]/u.test(reference)) {
    throw new CourierInvoiceError("Payment reference must contain 1-120 visible characters.");
  }
  const paidOn = parseIsoDate(input.paidOn, "Payment date");
  if (paidOn.getTime() > Date.now() + 86_400_000) throw new CourierInvoiceError("Payment date cannot be in the future.");
  const amountMinor = parseRupeesToMinor(input.amount, "Payment amount");
  return serializableTransaction(async (tx) => {
    const invoice = await loadInvoice(tx, actor.shop, input.invoiceId);
    const existing = await tx.courierInvoicePayment.findUnique({
      where: { shop_invoiceId_reference: { shop: actor.shop, invoiceId: invoice.id, reference } },
    });
    if (existing) {
      if (existing.amountMinor === amountMinor && existing.paidOn.getTime() === paidOn.getTime()
        && existing.bankTransactionId === input.bankTransactionId) return { created: false };
      throw new CourierInvoiceError(`Payment reference ${reference} is already recorded with different details.`);
    }
    const paid = await paidTotal(tx, actor.shop, invoice.id);
    assertPaymentAllowed(invoice.status, invoice.netPayableMinor, paid, amountMinor);
    if (input.bankTransactionId) {
      const credit = await tx.financeBankCredit.findFirst({ where: { shop: actor.shop, id: input.bankTransactionId } });
      if (!credit) throw new CourierInvoiceError("Choose a bank credit imported for this store.");
      if (credit.currency !== invoice.currency) throw new CourierInvoiceError("The bank credit currency differs from the invoice currency.");
      const linked = await tx.courierInvoicePayment.aggregate({
        where: { shop: actor.shop, bankTransactionId: credit.id }, _sum: { amountMinor: true },
      });
      if ((linked._sum.amountMinor ?? 0n) + amountMinor > credit.amountMinor) {
        throw new CourierInvoiceError("The bank credit is already linked to other courier payments for its full amount.");
      }
    }
    await tx.courierInvoicePayment.create({ data: {
      shop: actor.shop, invoiceId: invoice.id, paidOn, amountMinor, reference, bankTransactionId: input.bankTransactionId, createdBy: actor.actorId,
    } });
    await tx.courierInvoice.update({
      where: { id: invoice.id },
      data: { status: paymentDerivedStatus(invoice.netPayableMinor, paid + amountMinor, invoice.status === "DISPUTED") },
    });
    await recordFinanceAudit(tx, actor, "courier_invoice.payment", invoice.id, {
      reference, amountMinor: amountMinor.toString(), bankTransactionId: input.bankTransactionId,
    });
    return { created: true };
  });
}

export async function setInvoiceDispute(actor: Actor, invoiceId: string, disputed: boolean, note: string) {
  const text = note.trim();
  if (disputed && (!text || text.length > 500)) throw new CourierInvoiceError("Dispute note must contain 1-500 characters.");
  return serializableTransaction(async (tx) => {
    const invoice = await loadInvoice(tx, actor.shop, invoiceId);
    if (invoice.status === "DRAFT") throw new CourierInvoiceError("Post the invoice before disputing it.");
    if (disputed === (invoice.status === "DISPUTED")) return { ok: true };
    const paid = await paidTotal(tx, actor.shop, invoiceId);
    await tx.courierInvoice.update({ where: { id: invoiceId }, data: disputed
      ? { status: "DISPUTED", disputeNote: text, disputedAt: new Date() }
      : { status: paymentDerivedStatus(invoice.netPayableMinor, paid, false), disputeNote: text || invoice.disputeNote } });
    await recordFinanceAudit(tx, actor, disputed ? "courier_invoice.dispute" : "courier_invoice.dispute_resolved", invoiceId, { note: text });
    return { ok: true };
  });
}

export async function listBankCreditChoices(shop: string, currency: string) {
  const credits = await db.financeBankCredit.findMany({
    where: { shop, currency }, orderBy: { bookedDate: "desc" }, take: 50,
    select: { id: true, bankLabel: true, creditReference: true, bookedDate: true, amountMinor: true },
  });
  return credits.map((credit) => ({
    id: credit.id, label: `${credit.bankLabel} ${credit.creditReference} (${credit.bookedDate.toISOString().slice(0, 10)})`, amountMinor: credit.amountMinor.toString(),
  }));
}

export async function loadInvoiceList(shop: string, now = new Date()) {
  const [accounts, invoices, review] = await Promise.all([
    db.courierAccount.findMany({ where: { shop }, select: { id: true, label: true, provider: true }, orderBy: { label: "asc" } }),
    db.courierInvoice.findMany({ where: { shop }, orderBy: [{ periodEnd: "desc" }, { createdAt: "desc" }], take: 200 }),
    db.courierInvoiceLine.findMany({
      where: { shop, lineStatus: { not: "MATCHED" } }, orderBy: { sourceLine: "asc" }, take: 100,
    }),
  ]);
  const sums = await db.courierInvoicePayment.groupBy({ by: ["invoiceId"], where: { shop }, _sum: { amountMinor: true } });
  const paidBy = new Map(sums.map((row) => [row.invoiceId, row._sum.amountMinor ?? 0n]));
  const labels = new Map(accounts.map((account) => [account.id, `${account.label} (${account.provider})`]));
  const byAccount = new Map<string, { accountId: string; label: string; currency: string; outstandingMinor: bigint; aging: Record<AgingBucket, bigint> }>();
  const rows = invoices.map((invoice) => {
    const paid = paidBy.get(invoice.id) ?? 0n;
    const outstanding = invoice.status === "DRAFT" ? 0n : invoice.netPayableMinor - paid;
    if (outstanding > 0n) {
      const key = `${invoice.accountId}:${invoice.currency}`;
      const entry = byAccount.get(key) ?? {
        accountId: invoice.accountId, label: labels.get(invoice.accountId) ?? invoice.accountId, currency: invoice.currency, outstandingMinor: 0n,
        aging: Object.fromEntries(AGING_BUCKETS.map((bucket) => [bucket, 0n])) as Record<AgingBucket, bigint>,
      };
      entry.outstandingMinor += outstanding;
      entry.aging[agingBucket(invoice.periodEnd, now)] += outstanding;
      byAccount.set(key, entry);
    }
    return {
      id: invoice.id, invoiceNumber: invoice.invoiceNumber, account: labels.get(invoice.accountId) ?? invoice.accountId, currency: invoice.currency,
      periodStart: invoice.periodStart.toISOString().slice(0, 10), periodEnd: invoice.periodEnd.toISOString().slice(0, 10),
      status: invoice.status, netPayableMinor: invoice.netPayableMinor.toString(), paidMinor: paid.toString(), outstandingMinor: outstanding.toString(),
      differenceMinor: invoice.differenceMinor.toString(),
    };
  });
  const invoiceNumbers = new Map(invoices.map((invoice) => [invoice.id, invoice.invoiceNumber]));
  const extraCurrencies = new Map<string, string>();
  const missingNumbers = review.filter((line) => !invoiceNumbers.has(line.invoiceId));
  if (missingNumbers.length) {
    const extra = await db.courierInvoice.findMany({
      where: { shop, id: { in: [...new Set(missingNumbers.map((line) => line.invoiceId))] } }, select: { id: true, invoiceNumber: true, currency: true },
    });
    for (const invoice of extra) { invoiceNumbers.set(invoice.id, invoice.invoiceNumber); extraCurrencies.set(invoice.id, invoice.currency); }
  }
  const currencies = new Map([...extraCurrencies, ...invoices.map((invoice): [string, string] => [invoice.id, invoice.currency])]);
  const since = new Date(now.getTime() - 90 * 86_400_000);
  const notInvoiced = await loadNotInvoiced(shop, null, since, now);
  return {
    accounts: accounts.map((account) => ({ id: account.id, label: `${account.label} (${account.provider})` })),
    invoices: rows,
    outstanding: [...byAccount.values()].map((entry) => ({
      accountId: entry.accountId, label: entry.label, currency: entry.currency, outstandingMinor: entry.outstandingMinor.toString(),
      aging: Object.fromEntries(AGING_BUCKETS.map((bucket) => [bucket, entry.aging[bucket].toString()])) as Record<AgingBucket, string>,
    })),
    review: review.map((line) => ({
      id: line.id, invoiceId: line.invoiceId, invoiceNumber: invoiceNumbers.get(line.invoiceId) ?? "", trackingNumber: line.trackingNumber,
      lineStatus: line.lineStatus, codMinor: line.codMinor.toString(), note: line.note,
      currency: currencies.get(line.invoiceId) ?? "PKR",
    })),
    notInvoiced,
  };
}

async function loadNotInvoiced(shop: string, accountId: string | null, from: Date, to: Date) {
  const delivered = await db.shipment.findMany({
    where: { shop, status: "DELIVERED", codMinor: { gt: 0n }, statusAt: { gte: from, lt: new Date(to.getTime() + 86_400_000) }, ...(accountId ? { accountId } : {}) },
    orderBy: { statusAt: "desc" }, take: 500,
    select: { accountId: true, trackingNumber: true, codMinor: true, currency: true, statusAt: true },
  });
  if (!delivered.length) return [];
  const lines = await db.courierInvoiceLine.findMany({
    where: { shop, trackingNumber: { in: delivered.map((shipment) => shipment.trackingNumber) } },
    select: { accountId: true, trackingNumber: true },
  });
  const invoiced = new Set(lines.map((line) => `${line.accountId}\u0000${line.trackingNumber}`));
  const keyOf = (shipment: { accountId: string; trackingNumber: string }) => `${shipment.accountId}\u0000${shipment.trackingNumber}`;
  return findNotInvoiced(delivered.map((shipment) => ({ ...shipment, trackingNumber: keyOf(shipment), tracking: shipment.trackingNumber })), invoiced)
    .slice(0, 100)
    .map((shipment) => ({
      accountId: shipment.accountId, trackingNumber: shipment.tracking, codMinor: shipment.codMinor.toString(),
      currency: shipment.currency, deliveredOn: shipment.statusAt.toISOString().slice(0, 10),
    }));
}

export async function loadInvoiceDetail(shop: string, id: string) {
  const invoice = await db.courierInvoice.findFirst({ where: { shop, id }, include: { lines: { orderBy: { sourceLine: "asc" } }, payments: { orderBy: { paidOn: "asc" } } } });
  if (!invoice) return null;
  const account = await db.courierAccount.findFirst({ where: { shop, id: invoice.accountId }, select: { label: true, provider: true } });
  const credits = await db.financeBankCredit.findMany({
    where: { shop, id: { in: invoice.payments.flatMap((payment) => (payment.bankTransactionId ? [payment.bankTransactionId] : [])) } },
    select: { id: true, bankLabel: true, creditReference: true },
  });
  const creditById = new Map(credits.map((credit) => [credit.id, `${credit.bankLabel} ${credit.creditReference}`]));
  const paid = invoice.payments.reduce((total, payment) => total + payment.amountMinor, 0n);
  const notInvoiced = await loadNotInvoiced(shop, invoice.accountId, invoice.periodStart, invoice.periodEnd);
  const recon = reconcileHeader(headerOf(invoice), invoice.lines.map((line) => ({
    sourceLine: line.sourceLine, trackingNumber: line.trackingNumber, codMinor: line.codMinor,
    deliveryChargeMinor: line.deliveryChargeMinor, returnChargeMinor: line.returnChargeMinor, taxMinor: line.taxMinor,
  })));
  const credit = await listBankCreditChoices(shop, invoice.currency);
  const freight = await freightCheckForInvoice(shop, invoice.accountId, invoice.currency, invoice.lines);
  return {
    id: invoice.id, invoiceNumber: invoice.invoiceNumber, status: invoice.status, currency: invoice.currency,
    account: account ? `${account.label} (${account.provider})` : invoice.accountId,
    periodStart: invoice.periodStart.toISOString().slice(0, 10), periodEnd: invoice.periodEnd.toISOString().slice(0, 10),
    header: Object.fromEntries(HEADER_FIELDS.map((key) => [key, invoice[key].toString()])) as Record<keyof InvoiceHeader, string>,
    reconciliation: serializeRecon(recon),
    paidMinor: paid.toString(), outstandingMinor: (invoice.status === "DRAFT" ? 0n : invoice.netPayableMinor - paid).toString(),
    disputeNote: invoice.disputeNote, sourceChecksum: invoice.sourceChecksum, createdBy: invoice.createdBy,
    createdAt: invoice.createdAt.toISOString().slice(0, 10),
    lines: invoice.lines.map((line) => ({
      id: line.id, trackingNumber: line.trackingNumber, orderName: line.orderName, lineStatus: line.lineStatus, note: line.note,
      codMinor: line.codMinor.toString(), deliveryChargeMinor: line.deliveryChargeMinor.toString(),
      returnChargeMinor: line.returnChargeMinor.toString(), taxMinor: line.taxMinor.toString(),
      freight: freight?.lines.get(line.id) ?? null,
    })),
    freightTotals: freight ? { ...freight.totals, toleranceMinor: freight.toleranceMinor } : null,
    payments: invoice.payments.map((payment) => ({
      id: payment.id, paidOn: payment.paidOn.toISOString().slice(0, 10), amountMinor: payment.amountMinor.toString(), reference: payment.reference,
      bankVerified: payment.bankTransactionId ? (creditById.get(payment.bankTransactionId) ?? "linked credit") : null,
    })),
    notInvoiced, creditChoices: credit,
  };
}

export type InvoiceDetail = NonNullable<Awaited<ReturnType<typeof loadInvoiceDetail>>>;

export async function exportInvoicesCsv(shop: string, invoiceId: string | null) {
  const invoices = await db.courierInvoice.findMany({
    where: { shop, ...(invoiceId ? { id: invoiceId } : {}) }, orderBy: [{ periodEnd: "desc" }, { invoiceNumber: "asc" }],
    include: { lines: { orderBy: { sourceLine: "asc" } }, payments: true },
  });
  if (invoiceId && invoices.length === 0) return null;
  const header = ["invoice_number", "account_id", "status", "currency", "period_start", "period_end", "tracking_number", "order",
    "cod_minor", "delivery_charge_minor", "return_charge_minor", "tax_minor", "line_status", "note",
    "invoice_net_payable_minor", "invoice_paid_minor", "invoice_outstanding_minor"];
  const rows: (string | bigint | null)[][] = [header];
  for (const invoice of invoices) {
    const paid = invoice.payments.reduce((total, payment) => total + payment.amountMinor, 0n);
    const common = [invoice.netPayableMinor, paid, invoice.status === "DRAFT" ? 0n : invoice.netPayableMinor - paid];
    for (const line of invoice.lines) {
      rows.push([invoice.invoiceNumber, invoice.accountId, invoice.status, invoice.currency, invoice.periodStart.toISOString().slice(0, 10),
        invoice.periodEnd.toISOString().slice(0, 10), line.trackingNumber, line.orderName, line.codMinor, line.deliveryChargeMinor,
        line.returnChargeMinor, line.taxMinor, line.lineStatus, line.note, ...common]);
    }
  }
  return safeCsv(rows);
}

export type { ClassifiedLine };
