import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import db from "../db.server";
import { serializableTransaction } from "./serializable.server";
import { autopostSummary, syncAllocationKhata } from "./ledger/autopost.server";
import { MAX_CSV_BYTES } from "./csv";
import {
  FinanceInputError,
  parseBankCreditCsv,
  parseRemittanceCsv,
  safeCsv,
  suggestExactMatches,
  summarizeFinanceClose,
  verifyAllocation,
} from "./finance";
import type { AllocationSide, RemittanceInput, RemittanceRowInput } from "./finance";

const FINANCE_PAGE_SIZE = 40;
const DATABASE_BIGINT_MAX = 9_223_372_036_854_775_807n;

type Transaction = Prisma.TransactionClient;

type Actor = { shop: string; actorId: string };

type ExistingRemittance = Pick<RemittanceInput, "currency" | "payoutDate" | "payoutReference" | "netMinor" | "rows">;

type ReviewInput = { remittanceId: string; bankCreditId: string; requestKey: string } & (
  | { method: "EXACT" }
  | { method: "REVIEWED"; amountMinor: bigint; note: string }
);

export const financeTransaction = serializableTransaction;

function digest(text: string) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function recordFinanceAudit(tx: Transaction, actor: Actor, action: string, referenceId: string, details: Prisma.InputJsonObject) {
  return tx.financeAudit.create({ data: { ...actor, action, referenceId, details } });
}

function sameRemittance(input: RemittanceInput, saved: ExistingRemittance) {
  function fingerprint(row: RemittanceRowInput) {
    return [row.trackingNumber, row.collectedMinor.toString(), row.freightMinor.toString(), row.feesMinor.toString(),
      row.incomeWithholdingMinor.toString(), row.salesWithholdingMinor.toString(), row.serviceTaxMinor.toString(),
      row.adjustmentMinor.toString(), row.netMinor.toString()].join("\u0000");
  }
  if (input.currency !== saved.currency || input.payoutDate.getTime() !== saved.payoutDate.getTime()
    || input.payoutReference !== saved.payoutReference || input.netMinor !== saved.netMinor
    || input.rows.length !== saved.rows.length) return false;
  const savedRows = new Map(saved.rows.map((row) => [row.rowReference, fingerprint(row)]));
  return input.rows.every((row) => savedRows.get(row.rowReference) === fingerprint(row));
}

export async function readFinanceForm(request: Request, fileCount: 1 | 2 = 1) {
  const maxBytes = fileCount * MAX_CSV_BYTES + 65_536;
  const limitMessage = fileCount === 1 ? "The form must contain at most one CSV file of 1 MB or less."
    : "The form must contain at most two CSV files of 1 MB or less each.";
  if (!request.body || Number(request.headers.get("content-length")) > maxBytes) {
    throw new FinanceInputError(limitMessage);
  }
  const reader = request.body.getReader();
  const pieces: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new FinanceInputError(limitMessage);
      }
      pieces.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const part of pieces) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  try {
    return await new Response(body, { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw new FinanceInputError("The finance form could not be read.");
  }
}

export async function readFinanceCsvFile(value: FormDataEntryValue | null) {
  if (!value || typeof value === "string" || !value.size || value.size > MAX_CSV_BYTES) {
    throw new FinanceInputError("Choose a CSV file of 1 MB or less.");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await value.arrayBuffer());
  } catch {
    throw new FinanceInputError("Save the CSV using UTF-8 encoding and try again.");
  }
}

export function financeField(value: FormDataEntryValue | null, label: string, limit = 120) {
  const input = typeof value === "string" ? value.trim() : "";
  if (!input || input.length > limit || /[\p{Cc}\p{Cf}]/u.test(input)) {
    throw new FinanceInputError(`${label} must contain 1–${limit} visible characters.`);
  }
  return input;
}

export async function importRemittances(actor: Actor, accountId: string, csv: string) {
  const batches = parseRemittanceCsv(csv);
  const fileDigest = digest(csv);
  const rowCount = batches.reduce((count, batch) => count + batch.rows.length, 0);
  return financeTransaction(async (tx) => {
    const account = await tx.courierAccount.findFirst({ where: { shop: actor.shop, id: accountId } });
    if (!account) throw new FinanceInputError("Choose a courier account in this store.");
    const previous = await tx.financeRemittanceImport.findUnique({
      where: { shop_accountId_digest: { shop: actor.shop, accountId, digest: fileDigest } },
    });
    if (previous) return { batchCount: 0, rowCount: 0, repeatedRows: previous.rowCount };
    const saved = await tx.financeRemittance.findMany({
      where: { shop: actor.shop, accountId, batchReference: { in: batches.map((batch) => batch.batchReference) } },
      include: { rows: true },
    });
    const byReference = new Map(saved.map((batch) => [batch.batchReference, batch]));
    const pending = batches.filter((batch) => {
      const existing = byReference.get(batch.batchReference);
      if (!existing) return true;
      if (!sameRemittance(batch, existing)) {
        throw new FinanceInputError(`Batch at CSV record ${batch.rows[0].sourceLine} was previously imported with different details. Use a separately referenced correction.`);
      }
      return false;
    });
    const source = await tx.financeRemittanceImport.create({
      data: { ...actor, accountId, digest: fileDigest, rowCount },
    });
    const inserts = pending.map((batch) => ({ id: randomUUID(), batch }));
    if (inserts.length) {
      await tx.financeRemittance.createMany({ data: inserts.map(({ id, batch }) => ({
        id, shop: actor.shop, accountId, provider: account.provider, importId: source.id,
        batchReference: batch.batchReference, payoutDate: batch.payoutDate, payoutReference: batch.payoutReference,
        currency: batch.currency, netMinor: batch.netMinor,
      })) });
      await tx.financeRemittanceRow.createMany({
        data: inserts.flatMap(({ id, batch }) => batch.rows.map((row) => ({ ...row, remittanceId: id, shop: actor.shop }))),
      });
    }
    const addedRows = pending.reduce((count, batch) => count + batch.rows.length, 0);
    await recordFinanceAudit(tx, actor, "REMITTANCE_IMPORTED", source.id, {
      accountId, digest: fileDigest, rowCount, addedRows, addedBatches: inserts.length,
    });
    return { batchCount: inserts.length, rowCount: addedRows, repeatedRows: rowCount - addedRows };
  });
}

export async function importBankCredits(actor: Actor, bankLabel: string, csv: string) {
  const credits = parseBankCreditCsv(csv);
  const fileDigest = digest(csv);
  return financeTransaction(async (tx) => {
    const previous = await tx.financeBankImport.findUnique({
      where: { shop_digest: { shop: actor.shop, digest: fileDigest } },
    });
    if (previous) {
      if (previous.bankLabel !== bankLabel) throw new FinanceInputError("This file was already imported under another bank account label.");
      return { creditCount: 0, repeatedRows: previous.rowCount };
    }
    const saved = await tx.financeBankCredit.findMany({
      where: { shop: actor.shop, bankLabel, creditReference: { in: credits.map((credit) => credit.creditReference) } },
    });
    const byReference = new Map(saved.map((credit) => [credit.creditReference, credit]));
    const pending = credits.filter((credit) => {
      const existing = byReference.get(credit.creditReference);
      if (!existing) return true;
      if (credit.bookedDate.getTime() !== existing.bookedDate.getTime() || credit.currency !== existing.currency
        || credit.amountMinor !== existing.amountMinor || credit.payoutReference !== existing.payoutReference) {
        throw new FinanceInputError(`Bank credit at CSV record ${credit.sourceLine} was previously imported with different details.`);
      }
      return false;
    });
    const source = await tx.financeBankImport.create({
      data: { ...actor, bankLabel, digest: fileDigest, rowCount: credits.length },
    });
    if (pending.length) {
      await tx.financeBankCredit.createMany({ data: pending.map((credit) => ({
        ...credit, shop: actor.shop, bankLabel, importId: source.id,
      })) });
    }
    await recordFinanceAudit(tx, actor, "BANK_IMPORTED", source.id, {
      bankLabel, digest: fileDigest, rowCount: credits.length, addedCredits: pending.length,
    });
    return { creditCount: pending.length, repeatedRows: credits.length - pending.length };
  });
}

const activeAllocations = { where: { reversedAt: null }, select: { amountMinor: true } } satisfies Prisma.FinanceAllocationFindManyArgs;

function allocatedMinor(allocations: { amountMinor: bigint }[]) {
  return allocations.reduce((total, allocation) => total + allocation.amountMinor, 0n);
}

function remittanceSide(batch: { id: string; currency: string; payoutReference: string | null; payoutDate: Date;
  netMinor: bigint; allocations: { amountMinor: bigint }[] }): AllocationSide {
  return { id: batch.id, currency: batch.currency, payoutReference: batch.payoutReference, date: batch.payoutDate,
    totalMinor: batch.netMinor, allocatedMinor: allocatedMinor(batch.allocations) };
}

function bankSide(credit: { id: string; currency: string; payoutReference: string | null; bookedDate: Date;
  amountMinor: bigint; allocations: { amountMinor: bigint }[] }): AllocationSide {
  return { id: credit.id, currency: credit.currency, payoutReference: credit.payoutReference, date: credit.bookedDate,
    totalMinor: credit.amountMinor, allocatedMinor: allocatedMinor(credit.allocations) };
}

async function exactMatch(tx: Transaction, shop: string, currency: string, payoutReference: string | null) {
  if (!payoutReference) return undefined;
  const where = { shop, currency, payoutReference };
  const [batches, credits] = await Promise.all([
    tx.financeRemittance.findMany({ where, include: { allocations: activeAllocations }, take: 2 }),
    tx.financeBankCredit.findMany({ where, include: { allocations: activeAllocations }, take: 2 }),
  ]);
  return suggestExactMatches(batches.map(remittanceSide), credits.map(bankSide))[0];
}

export async function reviewAllocation(actor: Actor, input: ReviewInput) {
  return financeTransaction(async (tx) => {
    const prior = await tx.financeAllocation.findUnique({ where: {
      shop_requestKey: { shop: actor.shop, requestKey: input.requestKey },
    } });
    if (prior) {
      const agrees = prior.remittanceId === input.remittanceId && prior.bankCreditId === input.bankCreditId
        && prior.method === input.method && (input.method === "EXACT" || (prior.amountMinor === input.amountMinor && prior.note === input.note));
      if (!agrees) throw new FinanceInputError("This review form was already submitted. Refresh the page and review again.");
      return;
    }
    const [batch, credit] = await Promise.all([
      tx.financeRemittance.findFirst({ where: { shop: actor.shop, id: input.remittanceId }, include: { allocations: activeAllocations } }),
      tx.financeBankCredit.findFirst({ where: { shop: actor.shop, id: input.bankCreditId }, include: { allocations: activeAllocations } }),
    ]);
    if (!batch || !credit) throw new FinanceInputError("Choose a remittance and bank credit in this store.");
    let amountMinor: bigint;
    let note: string;
    if (input.method === "EXACT") {
      const suggestion = await exactMatch(tx, actor.shop, batch.currency, batch.payoutReference);
      if (!suggestion || suggestion.remittanceId !== batch.id || suggestion.bankCreditId !== credit.id) {
        throw new FinanceInputError("The exact match is no longer available. Review the remaining balances.");
      }
      amountMinor = suggestion.amountMinor;
      note = "Reviewed exact reference, currency and amount against one bank credit.";
    } else {
      amountMinor = input.amountMinor;
      note = financeField(input.note, "Evidence note", 500);
    }
    verifyAllocation(remittanceSide(batch), bankSide(credit), amountMinor);
    const allocation = await tx.financeAllocation.create({
      data: { ...actor, remittanceId: batch.id, bankCreditId: credit.id, amountMinor, method: input.method, requestKey: input.requestKey, note },
    });
    await recordFinanceAudit(tx, actor, "ALLOCATION_RECORDED", allocation.id, {
      remittanceId: batch.id, bankCreditId: credit.id, amountMinor: amountMinor.toString(), currency: batch.currency, note,
    });
    // Khata and bank book postings follow the bank verification, in the same transaction.
    return { khata: autopostSummary(await syncAllocationKhata(tx, actor.shop, batch.id, credit.id)) };
  });
}

export async function reverseAllocation(actor: Actor, id: string, reason: string) {
  return financeTransaction(async (tx) => {
    const allocation = await tx.financeAllocation.findFirst({ where: { shop: actor.shop, id } });
    if (!allocation || allocation.reversedAt) throw new FinanceInputError("Choose an active allocation to reverse.");
    await tx.financeAllocation.update({ where: { id, shop: actor.shop }, data: {
      reversedAt: new Date(), reversedBy: actor.actorId, reversalReason: reason,
    } });
    await recordFinanceAudit(tx, actor, "ALLOCATION_REVERSED", id, { remittanceId: allocation.remittanceId, reason });
    return { khata: autopostSummary(await syncAllocationKhata(tx, actor.shop, allocation.remittanceId, allocation.bankCreditId)) };
  });
}

export async function openFinanceDispute(actor: Actor, remittanceId: string, reference: string, reason: string) {
  return financeTransaction(async (tx) => {
    const batch = await tx.financeRemittance.findFirst({ where: { shop: actor.shop, id: remittanceId }, select: { id: true } });
    if (!batch) throw new FinanceInputError("Choose a remittance in this store.");
    const existing = await tx.financeDispute.findFirst({ where: { shop: actor.shop, remittanceId, reference, resolvedAt: null } });
    if (existing) throw new FinanceInputError("An open dispute already uses this reference for the remittance.");
    const dispute = await tx.financeDispute.create({ data: { shop: actor.shop, remittanceId, reference, reason, openedBy: actor.actorId } });
    await recordFinanceAudit(tx, actor, "DISPUTE_OPENED", dispute.id, { remittanceId, reference, reason });
  });
}

export async function resolveFinanceDispute(actor: Actor, id: string, resolution: string) {
  return financeTransaction(async (tx) => {
    const dispute = await tx.financeDispute.findFirst({ where: { shop: actor.shop, id, resolvedAt: null } });
    if (!dispute) throw new FinanceInputError("Choose an open dispute in this store.");
    await tx.financeDispute.update({ where: { id, shop: actor.shop }, data: {
      resolvedAt: new Date(), resolvedBy: actor.actorId, resolution,
    } });
    await recordFinanceAudit(tx, actor, "DISPUTE_RESOLVED", id, { remittanceId: dispute.remittanceId, resolution });
  });
}

export function parseAllocationAmount(value: FormDataEntryValue | null) {
  const text = financeField(value, "Allocation amount", 19);
  if (!/^[1-9]\d{0,18}$/.test(text)) throw new FinanceInputError("Enter a positive integer amount in minor units.");
  const amount = BigInt(text);
  if (amount > DATABASE_BIGINT_MAX) throw new FinanceInputError("The allocation amount is too large.");
  return amount;
}

function shortDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

export async function loadFinanceWorkspace(shop: string, selectedId: string | null, reference: string | null) {
  const remittanceFilter = reference ? { OR: [{ batchReference: reference }, { payoutReference: reference }] } : {};
  const bankFilter = reference ? { OR: [{ creditReference: reference }, { payoutReference: reference }] } : {};
  const [accounts, batches, credits, selected, outstanding] = await Promise.all([
    db.courierAccount.findMany({ where: { shop }, select: { id: true, label: true, provider: true, status: true }, orderBy: { label: "asc" } }),
    db.financeRemittance.findMany({
      where: { shop, ...remittanceFilter }, include: { allocations: activeAllocations },
      orderBy: [{ payoutDate: "desc" }, { id: "asc" }], take: FINANCE_PAGE_SIZE,
    }),
    db.financeBankCredit.findMany({
      where: { shop, ...bankFilter }, include: { allocations: activeAllocations },
      orderBy: [{ bookedDate: "desc" }, { id: "asc" }], take: FINANCE_PAGE_SIZE,
    }),
    selectedId ? db.financeRemittance.findFirst({
      where: { shop, id: selectedId }, include: {
        source: { select: { digest: true, importedAt: true, actorId: true } },
        rows: { orderBy: { sourceLine: "asc" } },
        allocations: { include: { bankCredit: { include: { source: { select: { digest: true } } } } }, orderBy: { createdAt: "desc" } },
      },
    }) : Promise.resolve(null),
    db.$queryRaw<{
      id: string; accountId: string; trackingNumber: string; orderName: string; statusAt: Date; codMinor: bigint; currency: string;
    }[]>`
      SELECT s."id", s."accountId", s."trackingNumber", o."name" AS "orderName", s."statusAt", s."codMinor", s."currency"
      FROM "Shipment" s
      JOIN "MerchantOrder" o ON o."shop" = s."shop" AND o."id" = s."orderId"
      WHERE s."shop" = ${shop} AND s."status" = 'DELIVERED' AND s."codMinor" > 0
      AND NOT EXISTS (
        SELECT 1 FROM "FinanceRemittanceRow" r
        JOIN "FinanceRemittance" b ON b."shop" = r."shop" AND b."id" = r."remittanceId"
        WHERE r."shop" = s."shop" AND r."trackingNumber" = s."trackingNumber" AND b."accountId" = s."accountId"
      )
      ORDER BY s."statusAt", s."id"
      LIMIT ${FINANCE_PAGE_SIZE}
    `,
  ]);
  const accountLabels = new Map(accounts.map((account) => [account.id, account.label]));
  const displayBatch = (batch: typeof batches[number]) => ({
    id: batch.id, batchReference: batch.batchReference, payoutReference: batch.payoutReference,
    provider: batch.provider, accountLabel: accountLabels.get(batch.accountId) ?? batch.provider,
    payoutDate: shortDate(batch.payoutDate), currency: batch.currency, netMinor: batch.netMinor.toString(),
    allocatedMinor: allocatedMinor(batch.allocations).toString(),
    remainingMinor: (batch.netMinor - allocatedMinor(batch.allocations)).toString(),
  });
  const displayBank = (credit: typeof credits[number]) => ({
    id: credit.id, creditReference: credit.creditReference, payoutReference: credit.payoutReference,
    bankLabel: credit.bankLabel, bookedDate: shortDate(credit.bookedDate), currency: credit.currency,
    amountMinor: credit.amountMinor.toString(), remainingMinor: (credit.amountMinor - allocatedMinor(credit.allocations)).toString(),
  });
  const workspace = {
    accounts, batches: batches.map(displayBatch), credits: credits.map(displayBank),
    outstanding: outstanding.map((shipment) => ({
      ...shipment, accountLabel: accountLabels.get(shipment.accountId) ?? "Courier account",
      statusAt: shortDate(shipment.statusAt), codMinor: shipment.codMinor.toString(),
    })),
  };
  if (!selected) return { ...workspace, detail: null };

  const trackingNumbers = Array.from(new Set(selected.rows.map((row) => row.trackingNumber)));
  const [shipments, disputes, suggestion, otherCredits] = await Promise.all([
    db.shipment.findMany({
      where: { shop, accountId: selected.accountId, trackingNumber: { in: trackingNumbers } },
      select: { id: true, trackingNumber: true, orderId: true, codMinor: true, currency: true, status: true },
    }),
    db.financeDispute.findMany({ where: { shop, remittanceId: selected.id }, orderBy: { openedAt: "desc" } }),
    exactMatch(db, shop, selected.currency, selected.payoutReference),
    reference ? db.financeBankCredit.findMany({
      where: { shop, currency: selected.currency }, include: { allocations: activeAllocations },
      orderBy: [{ bookedDate: "desc" }, { id: "asc" }], take: FINANCE_PAGE_SIZE,
    }) : Promise.resolve([]),
  ]);
  const shipmentByTracking = new Map(shipments.map((shipment) => [shipment.trackingNumber, shipment]));
  const orders = await db.merchantOrder.findMany({
    where: { shop, id: { in: Array.from(new Set(shipments.map((shipment) => shipment.orderId))) } }, select: { id: true, name: true },
  });
  const orderNames = new Map(orders.map((order) => [order.id, order.name]));
  const usableCredits = new Map([...credits, ...otherCredits]
    .filter((credit) => credit.currency === selected.currency && credit.amountMinor > allocatedMinor(credit.allocations))
    .map((credit) => [credit.id, displayBank(credit)]));
  const exactCredit = suggestion?.remittanceId === selected.id
    ? usableCredits.get(suggestion.bankCreditId) ?? await db.financeBankCredit.findFirst({
      where: { shop, id: suggestion.bankCreditId }, include: { allocations: activeAllocations },
    }).then((value) => value ? displayBank(value) : null) : null;

  return {
    ...workspace,
    detail: {
      ...displayBatch({ ...selected, allocations: selected.allocations.filter((entry) => !entry.reversedAt) }),
      source: { ...selected.source, importedAt: selected.source.importedAt.toISOString() },
      reviewKey: randomUUID(), exactKey: randomUUID(),
      exactCredit, usableCredits: [...usableCredits.values()],
      rows: selected.rows.map((row) => {
        const shipment = shipmentByTracking.get(row.trackingNumber);
        return {
          id: row.id, sourceLine: row.sourceLine, rowReference: row.rowReference, trackingNumber: row.trackingNumber,
          order: shipment ? orderNames.get(shipment.orderId) ?? "Linked shipment" : null,
          orderId: shipment?.orderId ?? null, shipmentId: shipment?.id ?? null,
          shipmentStatus: shipment?.status ?? null, expectedMinor: shipment?.codMinor.toString() ?? null,
          shipmentCurrency: shipment?.currency ?? null, collectedMinor: row.collectedMinor.toString(),
          diffMinor: shipment?.currency === selected.currency ? (row.collectedMinor - shipment.codMinor).toString() : null,
          deductionsMinor: (row.freightMinor + row.feesMinor + row.incomeWithholdingMinor + row.salesWithholdingMinor + row.serviceTaxMinor).toString(),
          deductions: [
            { label: "Freight", amountMinor: row.freightMinor.toString() },
            { label: "Courier fees", amountMinor: row.feesMinor.toString() },
            { label: "Income tax withholding", amountMinor: row.incomeWithholdingMinor.toString() },
            { label: "Sales tax withholding", amountMinor: row.salesWithholdingMinor.toString() },
            { label: "Service tax", amountMinor: row.serviceTaxMinor.toString() },
          ].filter(({ amountMinor }) => amountMinor !== "0"),
          adjustmentMinor: row.adjustmentMinor.toString(), netMinor: row.netMinor.toString(),
        };
      }),
      allocations: selected.allocations.map((allocation) => ({
        id: allocation.id, amountMinor: allocation.amountMinor.toString(), method: allocation.method, note: allocation.note,
        actorId: allocation.actorId, createdAt: allocation.createdAt.toISOString(),
        reversedAt: allocation.reversedAt?.toISOString() ?? null, reversedBy: allocation.reversedBy, reversalReason: allocation.reversalReason,
        creditReference: allocation.bankCredit.creditReference, bankLabel: allocation.bankCredit.bankLabel,
        bankDigest: allocation.bankCredit.source.digest, sourceLine: allocation.bankCredit.sourceLine,
      })),
      disputes: disputes.map((dispute) => ({ ...dispute, openedAt: dispute.openedAt.toISOString(), resolvedAt: dispute.resolvedAt?.toISOString() ?? null })),
    },
  };
}

const MAX_EXPORT_RECORDS = 20_000;

export function financeExportPeriod(from: string, to: string) {
  function day(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") {
      throw new FinanceInputError("Choose a valid date range for the finance export.");
    }
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || shortDate(parsed) !== value) {
      throw new FinanceInputError("Choose a valid date range for the finance export.");
    }
    return parsed;
  }
  const after = day(from);
  const before = day(to);
  if (after > before || before.getTime() - after.getTime() > 365 * 86_400_000) {
    throw new FinanceInputError("Choose an export date range of 366 days or fewer.");
  }
  return { gte: after, lte: before };
}

async function buildFinanceLedger(tx: Transaction, shop: string, period: ReturnType<typeof financeExportPeriod>, currency?: string) {
  const scope = { shop, payoutDate: period, currency };
  const creditScope = { shop, bookedDate: period, currency };
  const [entries, credits, allocations, batches] = await Promise.all([
    tx.financeRemittanceRow.findMany({
      where: { shop, remittance: scope }, include: { remittance: { include: { source: true } } },
      orderBy: [{ remittanceId: "asc" }, { sourceLine: "asc" }], take: MAX_EXPORT_RECORDS + 1,
    }),
    tx.financeBankCredit.findMany({ where: creditScope, include: { source: true, allocations: activeAllocations },
      orderBy: [{ bookedDate: "asc" }, { id: "asc" }], take: MAX_EXPORT_RECORDS + 1 }),
    tx.financeAllocation.findMany({
      where: { shop, OR: [{ remittance: scope }, { bankCredit: creditScope }] },
      include: { remittance: { include: { source: true } }, bankCredit: { include: { source: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: MAX_EXPORT_RECORDS + 1,
    }),
    tx.financeRemittance.findMany({ where: scope, include: { allocations: activeAllocations, source: true },
      orderBy: [{ payoutDate: "asc" }, { id: "asc" }], take: MAX_EXPORT_RECORDS + 1 }),
  ]);
  const disputes = await tx.financeDispute.findMany({ where: { shop, remittanceId: { in: batches.map((batch) => batch.id) } },
    orderBy: [{ openedAt: "asc" }, { id: "asc" }], take: MAX_EXPORT_RECORDS + 1 });
  const adjustmentEvents = allocations.filter((allocation) => allocation.reversedAt).length
    + disputes.filter((dispute) => dispute.resolvedAt).length;
  if (entries.length + credits.length + allocations.length + batches.length + disputes.length + adjustmentEvents > MAX_EXPORT_RECORDS) {
    throw new FinanceInputError("This export contains more than 20,000 rows. Choose a shorter date range.");
  }
  const batchById = new Map(batches.map((batch) => [batch.id, batch]));
  const rows: (string | bigint | number | null)[][] = [[
    "type", "date", "currency", "courier_account", "batch_reference", "payout_reference", "bank_label", "credit_reference",
    "consignment", "source_row_reference", "source_record", "collected_minor", "freight_minor", "fees_minor",
    "income_withholding_minor", "sales_withholding_minor", "service_tax_minor", "adjustment_minor", "amount_minor",
    "allocated_minor", "remaining_minor", "courier_source_sha256", "bank_source_sha256", "actor", "detail",
    "record_id", "related_record_id", "status",
  ]];
  for (const batch of batches) {
    const allocated = allocatedMinor(batch.allocations);
    rows.push(["remittance", shortDate(batch.payoutDate), batch.currency, batch.accountId, batch.batchReference,
      batch.payoutReference, null, null, null, null, null, null, null, null, null, null, null, null,
      batch.netMinor, allocated, batch.netMinor - allocated, batch.source.digest, null, batch.source.actorId, null,
      batch.id, batch.source.id, batch.netMinor <= 0n ? "Adjustment" : batch.netMinor === allocated ? "Bank verified" : "Open"]);
  }
  for (const row of entries) {
    const batch = row.remittance;
    rows.push(["remittance_row", shortDate(batch.payoutDate), batch.currency, batch.accountId, batch.batchReference,
      batch.payoutReference, null, null, row.trackingNumber, row.rowReference, row.sourceLine, row.collectedMinor,
      row.freightMinor, row.feesMinor, row.incomeWithholdingMinor, row.salesWithholdingMinor, row.serviceTaxMinor,
      row.adjustmentMinor, row.netMinor, null, null, batch.source.digest, null, batch.source.actorId, null, row.id, batch.id, null]);
  }
  for (const credit of credits) {
    rows.push(["bank_credit", shortDate(credit.bookedDate), credit.currency, null, null, credit.payoutReference,
      credit.bankLabel, credit.creditReference, null, null, credit.sourceLine, null, null, null, null, null, null,
      null, credit.amountMinor, null, null, null, credit.source.digest, credit.source.actorId, null, credit.id, credit.source.id, null]);
  }
  for (const allocation of allocations) {
    const { remittance, bankCredit } = allocation;
    rows.push(["allocation", allocation.createdAt.toISOString(), remittance.currency, remittance.accountId, remittance.batchReference,
      remittance.payoutReference, bankCredit.bankLabel, bankCredit.creditReference, null, null, bankCredit.sourceLine, null,
      null, null, null, null, null, null, allocation.amountMinor, null, null, remittance.source.digest, bankCredit.source.digest,
      allocation.actorId, `${allocation.method}: ${allocation.note}`, allocation.id, remittance.id, allocation.reversedAt ? "Reversed" : "Active"]);
    if (allocation.reversedAt) rows.push(["allocation_reversal", allocation.reversedAt.toISOString(), remittance.currency,
      remittance.accountId, remittance.batchReference, remittance.payoutReference, bankCredit.bankLabel, bankCredit.creditReference,
      null, null, bankCredit.sourceLine, null, null, null, null, null, null, null, -allocation.amountMinor, null, null,
      remittance.source.digest, bankCredit.source.digest, allocation.reversedBy, allocation.reversalReason, allocation.id, remittance.id, "Reversal"]);
  }
  for (const dispute of disputes) {
    const batch = batchById.get(dispute.remittanceId);
    if (!batch) continue;
    rows.push(["dispute", dispute.openedAt.toISOString(), batch.currency, batch.accountId, batch.batchReference, batch.payoutReference,
      null, null, null, dispute.reference, null, null, null, null, null, null, null, null, null, null, null, batch.source.digest,
      null, dispute.openedBy, dispute.reason, dispute.id, batch.id, dispute.resolvedAt ? "Resolved" : "Open"]);
    if (dispute.resolvedAt) rows.push(["dispute_resolution", dispute.resolvedAt.toISOString(), batch.currency, batch.accountId,
      batch.batchReference, batch.payoutReference, null, null, null, dispute.reference, null, null, null, null, null, null, null,
      null, null, null, null, batch.source.digest, null, dispute.resolvedBy, dispute.resolution, dispute.id, batch.id, "Resolution"]);
  }
  return {
    csv: safeCsv(rows),
    recordCount: rows.length - 1,
    totals: summarizeFinanceClose(
      entries,
      batches.map((batch) => ({ netMinor: batch.netMinor, allocatedMinor: allocatedMinor(batch.allocations) })),
      credits.map((credit) => ({ amountMinor: credit.amountMinor, allocatedMinor: allocatedMinor(credit.allocations) })),
      disputes.filter((dispute) => !dispute.resolvedAt).length,
    ),
  };
}

export async function exportFinanceLedger(shop: string, from: string, to: string) {
  const period = financeExportPeriod(from, to);
  return db.$transaction(async (tx) => (await buildFinanceLedger(tx, shop, period)).csv, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  });
}

export async function createFinanceClose(actor: Actor, input: {
  requestKey: string;
  from: string;
  to: string;
  currency: string;
  note: string;
}) {
  const period = financeExportPeriod(input.from, input.to);
  if (!/^[A-Z]{3}$/.test(input.currency)) throw new FinanceInputError("Enter a three-letter uppercase currency code.");
  return financeTransaction(async (tx) => {
    const previous = await tx.financeClose.findUnique({ where: {
      shop_requestKey: { shop: actor.shop, requestKey: input.requestKey },
    }, select: { id: true, from: true, to: true, currency: true, note: true } });
    if (previous) {
      if (shortDate(previous.from) !== input.from || shortDate(previous.to) !== input.to
        || previous.currency !== input.currency || previous.note !== input.note) {
        throw new FinanceInputError("This close form was already submitted. Refresh the page and save another snapshot.");
      }
      return previous.id;
    }
    const ledger = await buildFinanceLedger(tx, actor.shop, period, input.currency);
    if (!ledger.recordCount) throw new FinanceInputError("Choose a period and currency with imported finance records.");
    const id = randomUUID();
    const capturedAt = new Date();
    const ledgerDigest = digest(ledger.csv);
    const { openDisputes, ...amounts } = ledger.totals;
    const snapshotCsv = safeCsv([
      ["close_id", "from", "through", "currency", "captured_at", "ledger_sha256", "metric", "amount_minor", "count"],
      ...Object.entries(amounts).map(([metric, value]) => [id, input.from, input.to, input.currency, capturedAt.toISOString(), ledgerDigest, metric, BigInt(value), null]),
      [id, input.from, input.to, input.currency, capturedAt.toISOString(), ledgerDigest, "openDisputes", null, openDisputes],
    ]);
    const snapshotDigest = digest(snapshotCsv);
    const snapshot = await tx.financeClose.create({
      data: {
        ...actor, id, requestKey: input.requestKey, from: period.gte, to: period.lte, currency: input.currency,
        note: input.note, totals: ledger.totals, ledgerDigest, snapshotCsv, snapshotDigest, createdAt: capturedAt,
      },
      select: { id: true },
    });
    await recordFinanceAudit(tx, actor, "PERIOD_CLOSE_SAVED", snapshot.id, {
      from: input.from, through: input.to, currency: input.currency, ledgerDigest, snapshotDigest,
    });
    return snapshot.id;
  });
}

export async function listFinanceCloses(shop: string) {
  const closes = await db.financeClose.findMany({
    where: { shop },
    select: { id: true, from: true, to: true, currency: true, actorId: true, note: true, totals: true, snapshotDigest: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 20,
  });
  return closes.map((close) => ({
    ...close, from: shortDate(close.from), to: shortDate(close.to), createdAt: close.createdAt.toISOString(),
    totals: close.totals as ReturnType<typeof summarizeFinanceClose>,
  }));
}

export async function getFinanceCloseExport(shop: string, id: string) {
  const snapshot = await db.financeClose.findFirst({
    where: { shop, id }, select: { from: true, to: true, currency: true, snapshotCsv: true, snapshotDigest: true },
  });
  if (!snapshot) return null;
  return {
    csv: snapshot.snapshotCsv,
    digest: snapshot.snapshotDigest,
    filename: `finance-close-${shortDate(snapshot.from)}-${shortDate(snapshot.to)}-${snapshot.currency}.csv`,
  };
}
