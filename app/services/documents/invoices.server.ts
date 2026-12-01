import { Prisma } from "@prisma/client";
import db from "../../db.server";
import { LedgerInputError, MAX_AMOUNT_MINOR, karachiToday, parseDay } from "../ledger/ledger";
import { cleanText } from "../ledger/ledger.server";
import type { Actor } from "../ledger/ledger.server";
import { InvoiceError, computeTotals, formatInvoiceNumber } from "./invoice-math";
import type { LineInput } from "./invoice-math";
import { renderInvoicePdf } from "./pdf";

type Tx = Prisma.TransactionClient;
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const isoDay = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);

export interface InvoiceInput {
  partyId: string; dueOn: string | null; notes: string; fbrInvoiceNumber: string; lines: LineInput[];
}

function cleanInput(input: InvoiceInput) {
  const notes = cleanText(input.notes, "Notes", 1000);
  const fbrInvoiceNumber = cleanText(input.fbrInvoiceNumber, "FBR invoice number", 60);
  const dueOn = input.dueOn ? parseDay(input.dueOn, "Due date") : null;
  const lines = input.lines.map((line) => ({ ...line, description: cleanText(line.description, "Line description", 200, true) }));
  return { notes, fbrInvoiceNumber, dueOn, lines, totals: computeTotals(lines) };
}

async function invoiceParty(tx: Tx | typeof db, shop: string, partyId: string) {
  const party = await tx.ledgerParty.findUnique({ where: { shop_id: { shop, id: partyId } } });
  if (!party) throw new InvoiceError("Choose a khata party for this invoice.");
  if (party.archivedAt) throw new InvoiceError("This party is archived.");
  if (party.kind === "SUPPLIER") throw new InvoiceError("Invoices are for customers and other parties, not suppliers.");
  return party;
}

const lineRows = (shop: string, lines: ReturnType<typeof cleanInput>["lines"], totals: ReturnType<typeof computeTotals>) =>
  lines.map((line, index) => ({
    shop, position: index + 1, description: line.description, quantity: line.quantity, unitPriceMinor: line.unitPriceMinor,
    discountMinor: line.discountMinor, taxRateBp: line.taxRateBp, netMinor: totals.lines[index].netMinor, taxMinor: totals.lines[index].taxMinor,
  }));

export async function createDraft(actor: Actor, input: InvoiceInput) {
  const clean = cleanInput(input);
  await invoiceParty(db, actor.shop, input.partyId);
  return db.invoice.create({
    data: {
      shop: actor.shop, partyId: input.partyId, dueOn: clean.dueOn ? day(clean.dueOn) : null, notes: clean.notes,
      fbrInvoiceNumber: clean.fbrInvoiceNumber, subtotalMinor: clean.totals.subtotalMinor, taxMinor: clean.totals.taxMinor,
      totalMinor: clean.totals.totalMinor, createdBy: actor.actorId,
      lines: { create: lineRows(actor.shop, clean.lines, clean.totals) },
    },
    select: { id: true },
  });
}

/** Issued and void invoices are immutable: only a DRAFT row can be updated. */
export async function updateDraft(actor: Actor, invoiceId: string, input: InvoiceInput) {
  const clean = cleanInput(input);
  await invoiceParty(db, actor.shop, input.partyId);
  await db.$transaction(async (tx) => {
    const changed = await tx.invoice.updateMany({
      where: { shop: actor.shop, id: invoiceId, status: "DRAFT" },
      data: {
        partyId: input.partyId, dueOn: clean.dueOn ? day(clean.dueOn) : null, notes: clean.notes, fbrInvoiceNumber: clean.fbrInvoiceNumber,
        subtotalMinor: clean.totals.subtotalMinor, taxMinor: clean.totals.taxMinor, totalMinor: clean.totals.totalMinor,
      },
    });
    if (changed.count !== 1) throw new InvoiceError("Only a draft invoice can be edited.");
    await tx.invoiceLine.deleteMany({ where: { shop: actor.shop, invoiceId } });
    await tx.invoiceLine.createMany({ data: lineRows(actor.shop, clean.lines, clean.totals).map((row) => ({ ...row, invoiceId })) });
  });
}

export async function deleteDraft(actor: Actor, invoiceId: string) {
  const removed = await db.invoice.deleteMany({ where: { shop: actor.shop, id: invoiceId, status: "DRAFT" } });
  if (removed.count !== 1) throw new InvoiceError("Only a draft invoice can be deleted. Void an issued invoice instead.");
}

/** Row lock on the invoice serialises issue/void of the same invoice. */
async function lockInvoice(tx: Tx, shop: string, invoiceId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "id" FROM "Invoice" WHERE "shop" = ${shop} AND "id" = ${invoiceId} FOR UPDATE`);
  if (rows.length !== 1) throw new InvoiceError("Invoice not found.");
}

/**
 * Allocates the next number for the shop and year inside the caller's transaction. The upsert takes a row lock on the
 * counter, so concurrent issues queue up; if the transaction later rolls back the counter rolls back too (no gap).
 */
export async function allocateInvoiceNumber(tx: Tx, shop: string, year: number) {
  const rows = await tx.$queryRaw<{ sequence: number }[]>(Prisma.sql`
    INSERT INTO "InvoiceCounter" AS c ("shop", "year", "next") VALUES (${shop}, ${year}, 2)
    ON CONFLICT ("shop", "year") DO UPDATE SET "next" = c."next" + 1
    RETURNING c."next" - 1 AS "sequence"`);
  const sequence = Number(rows[0]?.sequence);
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error("Invoice counter did not return a number.");
  return { sequence, number: formatInvoiceNumber(year, sequence) };
}

/** Issues a draft: allocates the number, posts one GAVE ledger entry (sourceType INVOICE) in the same transaction. Idempotent. */
export async function issueInvoice(actor: Actor, invoiceId: string, now = new Date()) {
  return db.$transaction(async (tx) => {
    await lockInvoice(tx, actor.shop, invoiceId);
    const invoice = await tx.invoice.findUniqueOrThrow({ where: { shop_id: { shop: actor.shop, id: invoiceId } } });
    if (invoice.status === "ISSUED") return { number: invoice.number as string, alreadyIssued: true };
    if (invoice.status === "VOID") throw new InvoiceError("A void invoice cannot be issued.");
    const party = await invoiceParty(tx, actor.shop, invoice.partyId);
    if (invoice.totalMinor <= 0n) throw new InvoiceError("An invoice needs a total above zero before it can be issued.");
    if (invoice.totalMinor > MAX_AMOUNT_MINOR) throw new InvoiceError("The invoice total is too large.");
    const issueDate = karachiToday(now);
    if (invoice.dueOn && isoDay(invoice.dueOn)! < issueDate) throw new InvoiceError("The due date cannot be before the issue date.");
    const year = Number(issueDate.slice(0, 4));
    const { sequence, number } = await allocateInvoiceNumber(tx, actor.shop, year);
    const [entry] = await tx.ledgerEntry.createManyAndReturn({
      data: [{
        shop: actor.shop, partyId: party.id, direction: "GAVE", amountMinor: invoice.totalMinor, occurredOn: day(issueDate),
        method: "OTHER", reference: number, sourceType: "INVOICE", sourceId: invoice.id, dueOn: invoice.dueOn,
        note: `Invoice ${number}`, createdBy: actor.actorId,
      }],
      skipDuplicates: true,
    });
    if (!entry) throw new Error("A ledger entry already exists for this invoice.");
    await tx.invoice.update({
      where: { shop_id: { shop: actor.shop, id: invoice.id } },
      data: {
        status: "ISSUED", year, sequence, number, issueDate: day(issueDate), issuedAt: now, issuedBy: actor.actorId, ledgerEntryId: entry.id,
      },
    });
    return { number, alreadyIssued: false };
  });
}

/** Voids an issued invoice and posts a reversal. The number stays on the invoice, so the series has no gap. Idempotent. */
export async function voidInvoice(actor: Actor, invoiceId: string, reason: string, now = new Date()) {
  const note = cleanText(reason, "Reason", 300, true);
  if (note.length < 3) throw new InvoiceError("Give a short reason for voiding.");
  return db.$transaction(async (tx) => {
    await lockInvoice(tx, actor.shop, invoiceId);
    const invoice = await tx.invoice.findUniqueOrThrow({ where: { shop_id: { shop: actor.shop, id: invoiceId } } });
    if (invoice.status === "VOID") return { alreadyVoid: true };
    if (invoice.status !== "ISSUED" || !invoice.ledgerEntryId) throw new InvoiceError("Only an issued invoice can be voided. Delete a draft instead.");
    const entry = await tx.ledgerEntry.findUniqueOrThrow({ where: { shop_id: { shop: actor.shop, id: invoice.ledgerEntryId } } });
    const existing = await tx.ledgerEntry.findUnique({ where: { shop_reversesEntryId: { shop: actor.shop, reversesEntryId: entry.id } } });
    const reversal = existing ?? (await tx.ledgerEntry.create({
      data: {
        shop: actor.shop, partyId: entry.partyId, direction: "GOT", amountMinor: entry.amountMinor, occurredOn: day(karachiToday(now)),
        method: entry.method, reference: entry.reference, sourceType: "REVERSAL", sourceId: entry.id, reversesEntryId: entry.id,
        note: `Void ${invoice.number}: ${note}`.slice(0, 300), createdBy: actor.actorId,
      },
    }));
    await tx.invoice.update({
      where: { shop_id: { shop: actor.shop, id: invoice.id } },
      data: { status: "VOID", voidedAt: now, voidedBy: actor.actorId, voidReason: note, voidLedgerEntryId: reversal.id },
    });
    return { alreadyVoid: false };
  });
}

// ---- reads ---------------------------------------------------------------------

export async function listInvoices(shop: string, take = 100) {
  const [invoices, parties] = await Promise.all([
    db.invoice.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take }),
    db.ledgerParty.findMany({ where: { shop, archivedAt: null, kind: { not: "SUPPLIER" } }, orderBy: { displayName: "asc" }, select: { id: true, displayName: true }, take: 500 }),
  ]);
  const names = new Map((await db.ledgerParty.findMany({ where: { shop, id: { in: [...new Set(invoices.map((row) => row.partyId))] } }, select: { id: true, displayName: true } })).map((row) => [row.id, row.displayName]));
  return { invoices: invoices.map((row) => ({ ...row, partyName: names.get(row.partyId) ?? "Unknown party" })), parties };
}

export async function loadInvoice(shop: string, invoiceId: string) {
  const invoice = await db.invoice.findUnique({ where: { shop_id: { shop, id: invoiceId } }, include: { lines: { orderBy: { position: "asc" } } } });
  if (!invoice) return null;
  const party = await db.ledgerParty.findUnique({ where: { shop_id: { shop, id: invoice.partyId } }, select: { displayName: true } });
  return { invoice, partyName: party?.displayName ?? "Unknown party" };
}

export async function invoicePdf(shop: string, invoiceId: string, generatedAt = new Date()) {
  const found = await loadInvoice(shop, invoiceId);
  if (!found) return null;
  const { invoice } = found;
  const workspace = await db.storeWorkspace.findUnique({ where: { shop }, select: { displayName: true } });
  const bytes = await renderInvoicePdf({
    merchant: workspace?.displayName || shop.replace(/\.myshopify\.com$/i, ""), status: invoice.status, year: invoice.year, sequence: invoice.sequence,
    issueDate: isoDay(invoice.issueDate), dueOn: isoDay(invoice.dueOn), partyName: found.partyName, fbrInvoiceNumber: invoice.fbrInvoiceNumber,
    notes: invoice.notes, voidReason: invoice.voidReason, lines: invoice.lines, subtotalMinor: invoice.subtotalMinor, taxMinor: invoice.taxMinor,
    totalMinor: invoice.totalMinor, generatedAt,
  });
  return { bytes, filename: `${invoice.number ?? "invoice-draft"}.pdf` };
}

export { LedgerInputError };
