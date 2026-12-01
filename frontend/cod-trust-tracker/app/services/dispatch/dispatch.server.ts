import { Prisma } from "@prisma/client";
import db from "../../db.server";
import { LogisticsInputError } from "../logistics/inputs";
import { dispatchShipments } from "../logistics/shipments.server";
import {
  classifyScan, formatLoadsheetNumber, normalizeScan, orderNamesForScan, trackingForScan,
  type ScanCandidate, type ScanResult,
} from "./scan";

const maxItems = 500;
const dispatchChunk = 100;
const closeAttempts = 3;

type Tx = Prisma.TransactionClient;

async function nextNumber(tx: Tx, shop: string) {
  const rows = await tx.$queryRaw<{ last: number }[]>`
    INSERT INTO "LoadsheetCounter" ("shop", "last") VALUES (${shop}, 1)
    ON CONFLICT ("shop") DO UPDATE SET "last" = "LoadsheetCounter"."last" + 1
    RETURNING "last"`;
  return formatLoadsheetNumber(rows[0].last);
}

/** Open the loadsheet for an account, or continue the one already open. */
export async function openLoadsheet(shop: string, actorId: string, accountId: string) {
  const account = await db.courierAccount.findFirst({ where: { shop, id: accountId, status: "ACTIVE" }, select: { id: true, provider: true } });
  if (!account) throw new LogisticsInputError("Choose an active courier account from this store.");
  for (let attempt = 0; attempt < 3; attempt++) {
    const open = await db.loadsheet.findFirst({ where: { shop, accountId, closedAt: null } });
    if (open) return open;
    try {
      return await db.$transaction(async (tx) => tx.loadsheet.create({
        data: { shop, accountId, provider: account.provider, number: await nextNumber(tx, shop), createdBy: actorId },
      }));
    } catch (error) {
      // Another request opened it first (one open loadsheet per account). Read it on the next pass.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    }
  }
  throw new LogisticsInputError("Could not open a loadsheet. Try again.");
}

async function lockOpenLoadsheet(tx: Tx, shop: string, loadsheetId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Loadsheet" WHERE "shop" = ${shop} AND "id" = ${loadsheetId} AND "closedAt" IS NULL FOR UPDATE`;
  if (!rows.length) throw new LogisticsInputError("This loadsheet is closed or does not exist. Open the loadsheet again.");
}

export type ScanOutcome = ScanResult & { count: number; pieces: number; codMinor: string };

export async function scanIntoLoadsheet(shop: string, actorId: string, loadsheetId: string, rawCode: string): Promise<ScanOutcome> {
  const code = normalizeScan(rawCode);
  return db.$transaction(async (tx) => {
    await lockOpenLoadsheet(tx, shop, loadsheetId);
    const sheet = await tx.loadsheet.findFirstOrThrow({ where: { shop, id: loadsheetId } });
    let result: ScanResult;
    if (!code) {
      result = classifyScan(code, [], { accountId: sheet.accountId, onThisSheet: new Set(), onOtherSheet: new Map() });
    } else {
      const names = orderNamesForScan(code);
      const shipments = await tx.shipment.findMany({
        where: {
          shop,
          OR: [
            { trackingNumber: trackingForScan(code) },
            ...names.map((name) => ({ order: { name: { equals: name, mode: "insensitive" as const } } })),
          ],
        },
        take: 20,
        select: {
          id: true, accountId: true, trackingNumber: true, status: true, pieces: true, codMinor: true,
          order: { select: { name: true, readiness: true, cancelledAt: true } },
        },
      });
      const placed = await tx.loadsheetItem.findMany({
        where: { shop, shipmentId: { in: shipments.map((shipment) => shipment.id) } },
        select: { shipmentId: true, loadsheetId: true },
      });
      const otherIds = [...new Set(placed.filter((item) => item.loadsheetId !== loadsheetId).map((item) => item.loadsheetId))];
      const sheets = otherIds.length
        ? await tx.loadsheet.findMany({ where: { shop, id: { in: otherIds } }, select: { id: true, number: true } })
        : [];
      const numberById = new Map(sheets.map((other) => [other.id, other.number]));
      const onThisSheet = new Set(placed.filter((item) => item.loadsheetId === loadsheetId).map((item) => item.shipmentId));
      const onOtherSheet = new Map(placed.filter((item) => item.loadsheetId !== loadsheetId)
        .map((item) => [item.shipmentId, numberById.get(item.loadsheetId) ?? "another loadsheet"]));
      const upper = trackingForScan(code);
      const candidates = shipments.map((shipment) => ({
        id: shipment.id, accountId: shipment.accountId, trackingNumber: shipment.trackingNumber,
        status: shipment.status, orderName: shipment.order.name,
        orderReady: shipment.order.readiness === "READY", orderCancelled: Boolean(shipment.order.cancelledAt),
        matchedBy: shipment.trackingNumber === upper ? "tracking" as const : "order" as const,
      } satisfies ScanCandidate & { matchedBy: "tracking" | "order" }));
      result = classifyScan(code, candidates, { accountId: sheet.accountId, onThisSheet, onOtherSheet });
      if (result.state === "added" && result.shipment) {
        if ((await tx.loadsheetItem.count({ where: { shop, loadsheetId } })) >= maxItems) {
          throw new LogisticsInputError(`A loadsheet holds at most ${maxItems} parcels. Close it and open a new one.`);
        }
        const source = shipments.find((shipment) => shipment.id === result.shipment?.id)!;
        await tx.loadsheetItem.create({
          data: {
            shop, loadsheetId, shipmentId: source.id, trackingNumber: source.trackingNumber,
            codMinor: source.codMinor, pieces: source.pieces, scannedBy: actorId,
          },
        });
      }
    }
    const totals = await tx.loadsheetItem.aggregate({
      where: { shop, loadsheetId }, _count: true, _sum: { pieces: true, codMinor: true },
    });
    return { ...result, count: totals._count, pieces: totals._sum.pieces ?? 0, codMinor: (totals._sum.codMinor ?? 0n).toString() };
  });
}

export async function removeLoadsheetItem(shop: string, loadsheetId: string, shipmentId: string) {
  await db.$transaction(async (tx) => {
    await lockOpenLoadsheet(tx, shop, loadsheetId);
    await tx.loadsheetItem.deleteMany({ where: { shop, loadsheetId, shipmentId } });
  });
  return "Parcel removed from the loadsheet.";
}

export async function loadsheetDetail(shop: string, id: string) {
  const sheet = await db.loadsheet.findFirst({ where: { shop, id } });
  if (!sheet) return null;
  const items = await db.loadsheetItem.findMany({ where: { shop, loadsheetId: id }, orderBy: [{ scannedAt: "asc" }, { shipmentId: "asc" }] });
  const shipments = await db.shipment.findMany({
    where: { shop, id: { in: items.map((item) => item.shipmentId) } },
    select: { id: true, status: true, order: { select: { name: true, city: true } } },
  });
  const byId = new Map(shipments.map((shipment) => [shipment.id, shipment]));
  const account = await db.courierAccount.findFirst({ where: { shop, id: sheet.accountId }, select: { label: true, provider: true, status: true, tokenCiphertext: true, settings: true, id: true, shop: true } });
  return {
    sheet, account,
    items: items.map((item) => ({
      ...item, orderName: byId.get(item.shipmentId)?.order.name ?? "", city: byId.get(item.shipmentId)?.order.city ?? "",
      status: byId.get(item.shipmentId)?.status ?? "",
    })),
  };
}

export function recentLoadsheets(shop: string, take = 15) {
  return db.loadsheet.findMany({ where: { shop }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take });
}

function cleanText(value: string, name: string, max: number, required: boolean) {
  const text = value.trim();
  if (required && !text) throw new LogisticsInputError(`Enter ${name}.`);
  if (text.length > max) throw new LogisticsInputError(`Use ${name} of at most ${max} characters.`);
  return text;
}

/**
 * Hand over every parcel on the loadsheet through the shipment service, then close the sheet. The
 * handoff is idempotent, so a failed or repeated close can simply be run again. Parcels scanned while
 * the close runs are picked up by the next pass, so a closed sheet never holds an undispatched parcel.
 */
export async function closeLoadsheet(shop: string, actorId: string, loadsheetId: string, handedOverTo: string, note: string) {
  const to = cleanText(handedOverTo, "the name of the rider or courier staff member", 100, true);
  const memo = cleanText(note, "a note", 350, false);
  const sheet = await db.loadsheet.findFirst({ where: { shop, id: loadsheetId } });
  if (!sheet) throw new LogisticsInputError("Choose a loadsheet from this store.");
  if (sheet.closedAt) return `${sheet.number} is already closed.`;
  for (let attempt = 0; attempt < closeAttempts; attempt++) {
    const items = await db.loadsheetItem.findMany({ where: { shop, loadsheetId }, select: { shipmentId: true } });
    if (!items.length) throw new LogisticsInputError("Scan at least one parcel before closing the loadsheet.");
    const ids = items.map((item) => item.shipmentId);
    const shipments = await db.shipment.findMany({
      where: { shop, id: { in: ids } },
      select: { id: true, status: true, trackingNumber: true, order: { select: { name: true, readiness: true, cancelledAt: true } } },
    });
    const blocked = shipments.filter((shipment) => (
      !["BOOKED", "DISPATCHED"].includes(shipment.status) || shipment.order.readiness !== "READY" || shipment.order.cancelledAt
    ));
    if (blocked.length || shipments.length !== ids.length) {
      throw new LogisticsInputError(
        `Remove these parcels before closing: ${blocked.map((shipment) => `${shipment.trackingNumber} (${shipment.order.name})`).join(", ") || "missing shipments"}.`,
      );
    }
    for (let start = 0; start < ids.length; start += dispatchChunk) {
      await dispatchShipments(shop, actorId, sheet.accountId, ids.slice(start, start + dispatchChunk));
    }
    const closed = await db.$transaction(async (tx) => {
      await lockOpenLoadsheet(tx, shop, loadsheetId);
      if ((await tx.loadsheetItem.count({ where: { shop, loadsheetId } })) !== ids.length) return false;
      await tx.loadsheet.updateMany({
        where: { shop, id: loadsheetId, closedAt: null },
        data: { closedAt: new Date(), closedBy: actorId, handedOverTo: to, note: memo || null },
      });
      return true;
    });
    if (closed) return `${sheet.number} closed. ${ids.length} parcel${ids.length === 1 ? "" : "s"} handed to ${to}.`;
  }
  throw new LogisticsInputError("Parcels were scanned while closing. Review the loadsheet and close it again.");
}
