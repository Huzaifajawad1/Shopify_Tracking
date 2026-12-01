import { Prisma } from "@prisma/client";
import db from "../../db.server";
import { karachiToday } from "./ledger";
import { postCashFromSource } from "./cashbook.server";

/**
 * Automatic khata postings. Every function here is idempotent and can be called from the event path
 * (inside the transaction that changed the source) or from the backfill, which only creates what is missing.
 *
 * States stay separate:
 *  - Shipment delivered: the courier owes the merchant (GAVE on the courier party, source SHIPMENT_COD).
 *  - Courier remittance claimed and bank-verified: the courier paid (GOT, source COURIER_REMITTANCE_ROW).
 *  - Bank credit matched: one BANK cash book IN entry (source BANK_CREDIT). A courier claim alone never posts to the bank book.
 * Buyers never become parties. References hold the order name and tracking number only.
 */

type Tx = Prisma.TransactionClient;

export const AUTOPOST_ACTOR = "system:khata-autopost";
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const isoDay = (value: Date) => value.toISOString().slice(0, 10);
const returnedStatuses = ["RETURNED", "RETURN_IN_TRANSIT", "VOIDED"];
const BANK_SOURCE = "BANK_CREDIT";
const BANK_REVERSAL_SOURCE = "BANK_CREDIT_REVERSAL";

export interface PostingCounts {
  codPosted: number; codReversed: number; settled: number; settlementReversed: number;
  bankPosted: number; bankReversed: number; needsReview: number;
}
export const emptyCounts = (): PostingCounts => ({
  codPosted: 0, codReversed: 0, settled: 0, settlementReversed: 0, bankPosted: 0, bankReversed: 0, needsReview: 0,
});
export function addCounts(total: PostingCounts, add: Partial<PostingCounts>) {
  for (const key of Object.keys(add) as (keyof PostingCounts)[]) total[key] += add[key] ?? 0;
  return total;
}

// ---- courier parties ----------------------------------------------------------

/** One party per courier account, created on demand and unique by [shop, courierAccountId]. */
export async function courierParty(tx: Tx, shop: string, accountId: string) {
  const existing = await tx.ledgerParty.findUnique({ where: { shop_courierAccountId: { shop, courierAccountId: accountId } } });
  if (existing) return existing;
  const account = await tx.courierAccount.findFirst({ where: { shop, id: accountId }, select: { id: true, label: true, provider: true } });
  if (!account) return null;
  const base = `${account.label} (${account.provider})`.slice(0, 110);
  for (const displayName of [base, `${base} #${account.id.slice(-6)}`]) {
    await tx.ledgerParty.createManyAndReturn({
      data: [{ shop, kind: "COURIER", displayName, courierAccountId: account.id, notes: "Created automatically for this courier account." }],
      skipDuplicates: true,
    });
    const created = await tx.ledgerParty.findUnique({ where: { shop_courierAccountId: { shop, courierAccountId: accountId } } });
    if (created) return created;
  }
  return null;
}

// ---- generation helper --------------------------------------------------------

/**
 * Entries for one source are keyed baseId, baseId#1, baseId#2 ... so a reversed posting can be posted again
 * when the facts change back, except when a person reversed it by hand: that decision is respected.
 */
const sourceIdFor = (baseId: string, generation: number) => (generation === 0 ? baseId : `${baseId}#${generation}`);

async function ledgerGenerations(tx: Tx, shop: string, sourceType: "SHIPMENT_COD" | "COURIER_REMITTANCE_ROW", baseId: string) {
  const entries = await tx.ledgerEntry.findMany({
    where: { shop, sourceType, OR: [{ sourceId: baseId }, { sourceId: { startsWith: `${baseId}#` } }] },
    orderBy: { createdAt: "asc" },
  });
  const reversals = entries.length
    ? await tx.ledgerEntry.findMany({ where: { shop, reversesEntryId: { in: entries.map((entry) => entry.id) } } })
    : [];
  const reversalOf = new Map(reversals.map((entry) => [entry.reversesEntryId as string, entry]));
  const active = entries.find((entry) => !reversalOf.has(entry.id)) ?? null;
  const last = entries.at(-1) ?? null;
  const manuallyReversed = Boolean(last && reversalOf.get(last.id) && reversalOf.get(last.id)!.createdBy !== AUTOPOST_ACTOR);
  return { entries, active, count: entries.length, manuallyReversed };
}

const SETTLE_PREFIX = "SETTLE:";

/**
 * Settlements of one shipment, across both key styles: new entries are keyed `SETTLE:<shipmentId>` (+ generation) so a second
 * remittance row for the same parcel can never post again; older entries are keyed by remittance row id and are found through
 * the rows that name the same tracking number. The row that owns an entry is recorded in its note as evidence.
 */
async function shipmentSettlement(tx: Tx, shop: string, shipment: { id: string; trackingNumber: string; accountId: string }) {
  const baseId = `${SETTLE_PREFIX}${shipment.id}`;
  const legacyRows = await tx.financeRemittanceRow.findMany({
    where: { shop, trackingNumber: shipment.trackingNumber, remittance: { accountId: shipment.accountId } }, select: { id: true },
  });
  const legacyIds = legacyRows.map((row) => row.id);
  const entries = await tx.ledgerEntry.findMany({
    where: { shop, sourceType: "COURIER_REMITTANCE_ROW", OR: [
      { sourceId: baseId }, { sourceId: { startsWith: `${baseId}#` } },
      ...(legacyIds.length ? [{ sourceId: { in: legacyIds } }, ...legacyIds.map((id) => ({ sourceId: { startsWith: `${id}#` } }))] : []),
    ] },
    orderBy: { createdAt: "asc" },
  });
  const reversals = entries.length ? await tx.ledgerEntry.findMany({ where: { shop, reversesEntryId: { in: entries.map((entry) => entry.id) } } }) : [];
  const reversalOf = new Map(reversals.map((entry) => [entry.reversesEntryId as string, entry]));
  const active = entries.filter((entry) => !reversalOf.has(entry.id));
  const current = entries.filter((entry) => (entry.sourceId ?? "").startsWith(baseId));
  const last = current.at(-1) ?? null;
  const manuallyReversed = Boolean(last && reversalOf.get(last.id) && reversalOf.get(last.id)!.createdBy !== AUTOPOST_ACTOR);
  const ownedBy = (entry: { sourceId: string | null; note: string }, rowId: string) =>
    (entry.sourceId ?? "").split("#")[0] === rowId || entry.note.includes(`row ${rowId} `);
  return { entries, active, nextKey: sourceIdFor(baseId, current.length), manuallyReversed, ownedBy };
}

async function reverseLedgerEntry(tx: Tx, shop: string, entry: { id: string; partyId: string; direction: "GAVE" | "GOT"; amountMinor: bigint; method: string; reference: string }, note: string) {
  const created = await tx.ledgerEntry.createManyAndReturn({
    data: [{
      shop, partyId: entry.partyId, direction: entry.direction === "GAVE" ? "GOT" : "GAVE", amountMinor: entry.amountMinor,
      occurredOn: day(karachiToday()), method: entry.method as "COD_REMITTANCE", reference: entry.reference, sourceType: "REVERSAL",
      sourceId: entry.id, reversesEntryId: entry.id, note: note.slice(0, 300), createdBy: AUTOPOST_ACTOR,
    }],
    skipDuplicates: true,
  });
  return created.length > 0;
}

// ---- delivered COD receivable --------------------------------------------------

export type ShipmentOutcome = "posted" | "reversed" | "unchanged" | "skipped" | "review";

export async function syncShipmentKhata(tx: Tx, shop: string, shipmentId: string): Promise<ShipmentOutcome> {
  const shipment = await tx.shipment.findFirst({
    where: { shop, id: shipmentId },
    select: {
      id: true, accountId: true, provider: true, status: true, statusAt: true, codMinor: true, currency: true, trackingNumber: true,
      order: { select: { name: true } },
    },
  });
  // Own-rider cash is tracked by rider handovers, which already post to the cash book.
  if (!shipment || shipment.provider === "SELF" || shipment.codMinor <= 0n || shipment.currency !== "PKR") return "skipped";
  const state = await ledgerGenerations(tx, shop, "SHIPMENT_COD", shipment.id);
  const customerReturned = shipment.status === "DELIVERED"
    && (await tx.returnIntake.count({ where: { shop, shipmentId: shipment.id, kind: "CUSTOMER_RETURN", status: { in: ["RECEIVED", "INSPECTED", "CLOSED"] } } })) > 0;
  const wantActive = shipment.status === "DELIVERED" && !customerReturned;

  if (wantActive) {
    if (state.active || state.manuallyReversed) return "unchanged";
    const party = await courierParty(tx, shop, shipment.accountId);
    if (!party) return "skipped";
    const created = await tx.ledgerEntry.createManyAndReturn({
      data: [{
        shop, partyId: party.id, direction: "GAVE", amountMinor: shipment.codMinor, occurredOn: day(karachiToday(shipment.statusAt)),
        method: "COD_REMITTANCE", reference: `${shipment.order.name} · ${shipment.trackingNumber}`.slice(0, 120), sourceType: "SHIPMENT_COD",
        sourceId: sourceIdFor(shipment.id, state.count), note: "Delivered COD parcel: the courier owes this amount.", createdBy: AUTOPOST_ACTOR,
      }],
      skipDuplicates: true,
    });
    return created.length ? "posted" : "unchanged";
  }
  if (state.active && (returnedStatuses.includes(shipment.status) || customerReturned)) {
    // The courier already paid this parcel: reversing the receivable would drive the courier balance to minus COD.
    // Keep both entries and hand it to a person to resolve with the courier.
    if ((await shipmentSettlement(tx, shop, shipment)).active.length) return "review";
    const reason = customerReturned ? "Customer return received after delivery." : `Shipment ${shipment.status.toLowerCase().replace(/_/g, " ")}.`;
    return (await reverseLedgerEntry(tx, shop, state.active, reason)) ? "reversed" : "unchanged";
  }
  return "unchanged";
}

// ---- courier remittance settlement ----------------------------------------------

/**
 * A remittance settles the courier party row by row once it is fully matched to bank credits (bank-verified).
 * A row posts only when it names exactly one shipment of the same courier account, that shipment has a delivered
 * COD posting, and the collected amount equals the COD amount. Anything else stays in Finance review.
 */
export async function syncRemittanceKhata(tx: Tx, shop: string, remittanceId: string): Promise<Partial<PostingCounts>> {
  const counts: Partial<PostingCounts> = { settled: 0, settlementReversed: 0, needsReview: 0 };
  const remittance = await tx.financeRemittance.findFirst({
    where: { shop, id: remittanceId },
    include: {
      rows: true, allocations: { where: { reversedAt: null }, include: { bankCredit: { select: { creditReference: true, bankLabel: true } } } },
    },
  });
  if (!remittance) return counts;
  const allocated = remittance.allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0n);
  const verified = remittance.netMinor > 0n && allocated >= remittance.netMinor && remittance.currency === "PKR";
  const evidence = remittance.allocations.map((allocation) => `${allocation.bankCredit.bankLabel}/${allocation.bankCredit.creditReference}`).join(", ");

  const shipments = await tx.shipment.findMany({
    where: { shop, accountId: remittance.accountId, trackingNumber: { in: remittance.rows.map((row) => row.trackingNumber) } },
    select: { id: true, trackingNumber: true, codMinor: true, order: { select: { name: true } } },
  });
  const byTracking = new Map(shipments.map((shipment) => [shipment.trackingNumber, shipment]));
  for (const row of remittance.rows) {
    const shipment = byTracking.get(row.trackingNumber);
    // Re-read per row: an earlier row of this same remittance may have just settled this parcel.
    const settlement = shipment ? await shipmentSettlement(tx, shop, { ...shipment, accountId: remittance.accountId }) : null;
    const own = settlement?.active.find((entry) => settlement.ownedBy(entry, row.id)) ?? null;
    if (!settlement || !shipment) {
      // No shipment to key on: only an old row-keyed entry can exist.
      const state = await ledgerGenerations(tx, shop, "COURIER_REMITTANCE_ROW", row.id);
      if (!verified) {
        if (state.active && (await reverseLedgerEntry(tx, shop, state.active, `Remittance ${remittance.batchReference} is no longer fully matched to the bank.`))) {
          counts.settlementReversed = (counts.settlementReversed ?? 0) + 1;
        }
      } else if (!state.active && !state.manuallyReversed) counts.needsReview = (counts.needsReview ?? 0) + 1;
      continue;
    }
    if (!verified) {
      if (own && (await reverseLedgerEntry(tx, shop, own, `Remittance ${remittance.batchReference} is no longer fully matched to the bank.`))) {
        counts.settlementReversed = (counts.settlementReversed ?? 0) + 1;
      }
      continue;
    }
    if (own) continue;
    if (settlement.active.length) {
      // Another row or remittance already settled this parcel: never credit the courier twice.
      counts.needsReview = (counts.needsReview ?? 0) + 1;
      continue;
    }
    if (settlement.manuallyReversed) continue;
    if (row.collectedMinor <= 0n || row.collectedMinor !== shipment.codMinor) { counts.needsReview = (counts.needsReview ?? 0) + 1; continue; }
    const receivable = await ledgerGenerations(tx, shop, "SHIPMENT_COD", shipment.id);
    if (!receivable.active) { counts.needsReview = (counts.needsReview ?? 0) + 1; continue; }
    const created = await tx.ledgerEntry.createManyAndReturn({
      data: [{
        shop, partyId: receivable.active.partyId, direction: "GOT", amountMinor: row.collectedMinor, occurredOn: remittance.payoutDate,
        method: "COD_REMITTANCE", reference: `${shipment.order.name} · ${row.trackingNumber} · ${remittance.batchReference}`.slice(0, 120),
        sourceType: "COURIER_REMITTANCE_ROW", sourceId: settlement.nextKey,
        note: `Evidence: remittance ${remittance.id} row ${row.id} (line ${row.sourceLine}); bank ${evidence}`.slice(0, 300), createdBy: AUTOPOST_ACTOR,
      }],
      skipDuplicates: true,
    });
    if (created.length) counts.settled = (counts.settled ?? 0) + 1;
  }
  return counts;
}

// ---- bank verification ------------------------------------------------------------

export async function syncBankCreditKhata(tx: Tx, shop: string, bankCreditId: string): Promise<Partial<PostingCounts>> {
  const credit = await tx.financeBankCredit.findFirst({
    where: { shop, id: bankCreditId }, include: { allocations: { where: { reversedAt: null }, select: { id: true } } },
  });
  if (!credit || credit.currency !== "PKR") return {};
  const entries = await tx.cashbookEntry.findMany({
    where: { shop, sourceType: BANK_SOURCE, OR: [{ sourceId: credit.id }, { sourceId: { startsWith: `${credit.id}#` } }] },
    orderBy: { createdAt: "asc" },
  });
  const reversed = entries.length
    ? new Set((await tx.cashbookEntry.findMany({ where: { shop, reversesId: { in: entries.map((entry) => entry.id) } }, select: { reversesId: true } })).map((row) => row.reversesId))
    : new Set<string | null>();
  const active = entries.find((entry) => !reversed.has(entry.id)) ?? null;
  if (credit.allocations.length && !active) {
    const { created } = await postCashFromSource(tx, {
      shop, sourceType: BANK_SOURCE, sourceId: sourceIdFor(credit.id, entries.length), account: "BANK", direction: "IN",
      amountMinor: credit.amountMinor, category: "COURIER_REMITTANCE", occurredOn: isoDay(credit.bookedDate),
      reference: `Bank credit ${credit.creditReference} · ${credit.bankLabel}`, createdBy: AUTOPOST_ACTOR,
    });
    return { bankPosted: created ? 1 : 0 };
  }
  if (!credit.allocations.length && active) {
    const created = await tx.cashbookEntry.createManyAndReturn({
      data: [{
        shop, account: active.account, direction: active.direction === "IN" ? "OUT" : "IN", amountMinor: active.amountMinor,
        category: active.category, occurredOn: day(karachiToday()), reference: `Reversal: bank match undone · ${active.reference}`.slice(0, 160),
        sourceType: BANK_REVERSAL_SOURCE, sourceId: active.id, reversesId: active.id, createdBy: AUTOPOST_ACTOR,
      }],
      skipDuplicates: true,
    });
    return { bankReversed: created.length };
  }
  return {};
}

/** Event hook for finance allocation changes: re-sync the remittance and the bank credit it touches. */
export async function syncAllocationKhata(tx: Tx, shop: string, remittanceId: string, bankCreditId: string): Promise<PostingCounts> {
  const counts = emptyCounts();
  addCounts(counts, await syncBankCreditKhata(tx, shop, bankCreditId));
  addCounts(counts, await syncRemittanceKhata(tx, shop, remittanceId));
  return counts;
}

// ---- backfill ------------------------------------------------------------------------

const BATCH = 200;

/** Posts or reverses what the given shipments need. Shared by the full rebuild and the per-shop sweep. */
async function syncShipmentBatch(shop: string, shipments: { id: string; status: string }[], counts: PostingCounts) {
  const ids = shipments.map((shipment) => shipment.id);
  const posted = await db.ledgerEntry.findMany({
    where: { shop, sourceType: "SHIPMENT_COD", OR: [{ sourceId: { in: ids } }, ...ids.map((id) => ({ sourceId: { startsWith: `${id}#` } }))] },
    select: { sourceId: true },
  });
  const postedIds = new Set(posted.map((entry) => (entry.sourceId ?? "").split("#")[0]));
  const returned = new Set((await db.returnIntake.findMany({
    where: { shop, shipmentId: { in: ids }, kind: "CUSTOMER_RETURN", status: { in: ["RECEIVED", "INSPECTED", "CLOSED"] } }, select: { shipmentId: true },
  })).map((row) => row.shipmentId));
  for (const shipment of shipments) {
    const isPosted = postedIds.has(shipment.id);
    const needsWork = shipment.status === "DELIVERED" ? !isPosted || returned.has(shipment.id) : isPosted;
    if (!needsWork) continue;
    const outcome = await db.$transaction((tx) => syncShipmentKhata(tx, shop, shipment.id));
    if (outcome === "posted") counts.codPosted++;
    if (outcome === "reversed") counts.codReversed++;
    // A parcel returned after the courier paid it stays posted both ways: a person resolves it with the courier.
    if (outcome === "review") counts.needsReview++;
  }
}

/**
 * Creates only what is missing, from current shipment, remittance and allocation facts. Safe to run repeatedly.
 * Each batch is its own transaction so a long run does not hold one transaction open.
 */
export async function rebuildKhataPostings(shop: string, options: { maxBatches?: number; since?: Date; shipmentsOnly?: boolean } = {}): Promise<PostingCounts & { truncated: boolean }> {
  const counts = emptyCounts();
  const maxBatches = options.maxBatches ?? 100;
  let truncated = false;

  let cursor: string | undefined;
  for (let batch = 0; ; batch++) {
    if (batch >= maxBatches) { truncated = true; break; }
    const shipments = await db.shipment.findMany({
      where: { shop, provider: { not: "SELF" }, codMinor: { gt: 0n }, status: { in: ["DELIVERED", ...returnedStatuses] },
        ...(options.since ? { updatedAt: { gte: options.since } } : {}) },
      select: { id: true, status: true }, orderBy: { id: "asc" }, take: BATCH, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!shipments.length) break;
    cursor = shipments.at(-1)!.id;
    await syncShipmentBatch(shop, shipments, counts);
    if (shipments.length < BATCH) break;
  }

  if (options.shipmentsOnly) return { ...counts, truncated };
  // Remittances that have, or had, a bank match; bank credits likewise.
  let remittanceCursor: string | undefined;
  for (let batch = 0; ; batch++) {
    if (batch >= maxBatches) { truncated = true; break; }
    const rows = await db.financeRemittance.findMany({
      where: { shop, allocations: { some: {} } }, select: { id: true }, orderBy: { id: "asc" }, take: BATCH,
      ...(remittanceCursor ? { cursor: { id: remittanceCursor }, skip: 1 } : {}),
    });
    if (!rows.length) break;
    remittanceCursor = rows.at(-1)!.id;
    for (const row of rows) addCounts(counts, await db.$transaction((tx) => syncRemittanceKhata(tx, shop, row.id)));
    if (rows.length < BATCH) break;
  }
  let creditCursor: string | undefined;
  for (let batch = 0; ; batch++) {
    if (batch >= maxBatches) { truncated = true; break; }
    const rows = await db.financeBankCredit.findMany({
      where: { shop, allocations: { some: {} } }, select: { id: true }, orderBy: { id: "asc" }, take: BATCH,
      ...(creditCursor ? { cursor: { id: creditCursor }, skip: 1 } : {}),
    });
    if (!rows.length) break;
    creditCursor = rows.at(-1)!.id;
    for (const row of rows) addCounts(counts, await db.$transaction((tx) => syncBankCreditKhata(tx, shop, row.id)));
    if (rows.length < BATCH) break;
  }
  return { ...counts, truncated };
}

/**
 * Sweeps one shop's shipments in (updatedAt, id) order from that shop's saved watermark, so nothing is skipped however old it is.
 * The watermark moves only after a batch has been synced; a failure leaves it where it was and the next pass retries.
 */
export async function sweepShopShipments(shop: string, maxBatches = 5) {
  const counts = emptyCounts();
  const saved = await db.khataSweepCursor.findUnique({ where: { shop } });
  let mark = saved?.watermarkAt ?? null;
  let markId = saved?.watermarkId ?? "";
  let more = false;
  for (let batch = 0; ; batch++) {
    if (batch >= maxBatches) { more = true; break; }
    const shipments = await db.shipment.findMany({
      where: {
        shop, provider: { not: "SELF" }, codMinor: { gt: 0n }, status: { in: ["DELIVERED", ...returnedStatuses] },
        ...(mark ? { OR: [{ updatedAt: { gt: mark } }, { updatedAt: mark, id: { gt: markId } }] } : {}),
      },
      select: { id: true, status: true, updatedAt: true }, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: BATCH,
    });
    if (!shipments.length) break;
    await syncShipmentBatch(shop, shipments, counts);
    const last = shipments.at(-1)!;
    mark = last.updatedAt; markId = last.id;
    await db.khataSweepCursor.upsert({
      where: { shop }, create: { shop, watermarkAt: mark, watermarkId: markId, sweptAt: new Date() },
      update: { watermarkAt: mark, watermarkId: markId, sweptAt: new Date() },
    });
    if (shipments.length < BATCH) break;
  }
  await db.khataSweepCursor.upsert({ where: { shop }, create: { shop, sweptAt: new Date() }, update: { sweptAt: new Date() } });
  return { counts, more };
}

/** Worker sweep: catches changes that have no event hook, such as customer returns received after delivery. */
export async function khataAutopostSweep(maxShops = 20, scope: { shops?: string[] } = {}) {
  // `scope.shops` limits the sweep to those shops (tests sharing a database); the worker passes none and sweeps every shop.
  const only = scope.shops ? Prisma.sql`AND s."shop" IN (${Prisma.join(scope.shops)})` : Prisma.empty;
  // Shops with shipments past their watermark, least recently swept first, so no shop can starve the others.
  const due = await db.$queryRaw<{ shop: string }[]>`
    SELECT s."shop" FROM "Shipment" s LEFT JOIN "KhataSweepCursor" c ON c."shop" = s."shop"
    WHERE s."codMinor" > 0 AND s."provider" <> 'SELF' AND s."status" IN ('DELIVERED', 'RETURNED', 'RETURN_IN_TRANSIT', 'VOIDED')
      AND (c."watermarkAt" IS NULL OR s."updatedAt" > c."watermarkAt" OR (s."updatedAt" = c."watermarkAt" AND s."id" > c."watermarkId"))
      ${only}
    GROUP BY s."shop", c."sweptAt" ORDER BY c."sweptAt" ASC NULLS FIRST, s."shop" ASC LIMIT ${maxShops}`;
  const total = emptyCounts();
  let failed = 0;
  for (const { shop } of due) {
    try {
      addCounts(total, (await sweepShopShipments(shop)).counts);
    } catch (error) {
      failed++;
      console.error(`Khata sweep failed for one shop. error=${error instanceof Error ? error.name : "UnknownError"}`);
      await db.khataSweepCursor.upsert({ where: { shop }, create: { shop, sweptAt: new Date() }, update: { sweptAt: new Date() } }).catch(() => undefined);
    }
  }
  return { shops: due.length, failed, counts: total };
}

export const autopostSummary = (counts: Partial<PostingCounts>) => {
  const parts = [
    counts.codPosted && `${counts.codPosted} delivered COD parcel(s) posted`, counts.codReversed && `${counts.codReversed} reversed`,
    counts.settled && `${counts.settled} remittance row(s) settled`, counts.settlementReversed && `${counts.settlementReversed} settlement(s) reversed`,
    counts.bankPosted && `${counts.bankPosted} bank credit(s) posted to the bank book`, counts.bankReversed && `${counts.bankReversed} bank posting(s) reversed`,
    counts.needsReview && `${counts.needsReview} row(s) left in Finance review`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Nothing new to post";
};
