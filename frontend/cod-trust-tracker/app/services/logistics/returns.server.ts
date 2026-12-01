import type { Prisma } from "@prisma/client";
import db from "../../db.server";
import { LogisticsInputError, trackingReference } from "./inputs";
import { syncShipmentKhata } from "../ledger/autopost.server";
import { logisticsTransaction } from "./shipments.server";
import { courierConflictDisposition, courierConflictPrefix, inspectedQuantity, itemDispositions, returnDispositionOptions, returnItemSummary } from "./returns";
import type { ReturnItemCounts, ReturnItemDisposition } from "./returns";

const inspectionLineLimit = 200;
const itemCountSelect = { externalLineId: true, restock: true, quarantine: true, dispose: true } as const;
type InspectionClient = Pick<Prisma.TransactionClient, "merchantOrderLine" | "returnIntake" | "returnItemInspection">;

/** Courier statuses that contradict a failed-delivery parcel already sitting in the warehouse. */
const returnConflictStatuses = ["DELIVERED", "REATTEMPT_REQUESTED", "OUT_FOR_DELIVERY"] as const;
export const returnConflictMessage = "The courier now reports this parcel as delivered or going out again, but it was received as a return. Resolve it with the courier before inspecting or closing the return. An operations or owner user can close it with a resolution note.";

/** True when a failed-delivery return was received but the courier's later status says the parcel is not coming back. */
export function returnConflictsWithShipment(kind: string, intakeStatus: string, shipmentStatus: string) {
  return kind === "RETURN_TO_ORIGIN" && intakeStatus !== "EXPECTED" && (returnConflictStatuses as readonly string[]).includes(shipmentStatus);
}

/** Adds `courierConflict` (the courier's current shipment status, or null) to intakes selected with `shipment.status`. */
export function markCourierConflicts<T extends { kind: string; status: string; shipment: { status: string } }>(intakes: T[]) {
  return intakes.map((intake) => ({
    ...intake,
    courierConflict: returnConflictsWithShipment(intake.kind, intake.status, intake.shipment.status) ? intake.shipment.status : null,
  }));
}

/**
 * `physicalScan` is set only by the warehouse scan path. A parcel physically in hand is evidence that it
 * came back, so a DELIVERY_FAILED shipment may open a failed-delivery return. Manual creation still needs the
 * courier to mark the shipment as returning. The shipment status is never changed here.
 */
export async function openReturn(
  shop: string, actorId: string, shipmentId: string, reference: string, reason: string, pieces: number,
  options: { physicalScan?: boolean } = {},
) {
  if (!reason || reason.length > 350) throw new LogisticsInputError("Enter a return reason of at most 350 characters.");
  return logisticsTransaction(async (tx) => {
    const shipment = await tx.shipment.findFirst({ where: { shop, id: shipmentId } });
    if (!shipment) throw new LogisticsInputError("Choose a shipment from this store.");
    const kind = shipment.status === "DELIVERED" ? "CUSTOMER_RETURN" : "RETURN_TO_ORIGIN";
    const openStatuses = options.physicalScan ? ["RETURN_IN_TRANSIT", "RETURNED", "DELIVERY_FAILED"] : ["RETURN_IN_TRANSIT", "RETURNED"];
    if (kind === "RETURN_TO_ORIGIN" && !openStatuses.includes(shipment.status)) {
      throw new LogisticsInputError("A failed-delivery return can be opened once the courier is returning the shipment.");
    }
    if (kind === "CUSTOMER_RETURN" && !reference) {
      throw new LogisticsInputError("Enter the reverse shipment tracking number for a customer return.");
    }
    const canonical = kind === "RETURN_TO_ORIGIN" ? shipment.trackingNumber : trackingReference(reference);
    if (kind === "CUSTOMER_RETURN" && canonical === shipment.trackingNumber) {
      throw new LogisticsInputError("Use the reverse shipment tracking number for a customer return.");
    }
    const existing = await tx.returnIntake.findUnique({
      where: { shop_accountId_reference: { shop, accountId: shipment.accountId, reference: canonical } },
    });
    if (existing) {
      if (existing.shipmentId !== shipment.id || existing.kind !== kind || existing.expectedPieces !== pieces) {
        throw new LogisticsInputError("This return reference is already registered with different details.");
      }
      return "The return is already registered.";
    }
    const totals = await tx.returnIntake.aggregate({
      where: { shop, shipmentId }, _sum: { expectedPieces: true },
    });
    if ((totals._sum.expectedPieces ?? 0) + pieces > shipment.pieces) {
      throw new LogisticsInputError("Expected return pieces cannot exceed the pieces on the shipment.");
    }
    await tx.returnIntake.create({
      data: { shop, shipmentId, accountId: shipment.accountId, kind, reference: canonical, createdBy: actorId, reason, expectedPieces: pieces },
    });
    return "Return registered for receiving.";
  });
}

export function receiveReturn(shop: string, actorId: string, accountId: string, tracking: string, pieces: number) {
  const reference = trackingReference(tracking);
  return logisticsTransaction(async (tx) => {
    const intake = await tx.returnIntake.findUnique({
      where: { shop_accountId_reference: { shop, accountId, reference } },
      include: { shipment: { select: { status: true } } },
    });
    if (!intake) throw new LogisticsInputError("No registered return matches this scan in the selected account.");
    if (intake.status !== "EXPECTED") {
      if (intake.receivedPieces === pieces) return "This return was already received.";
      throw new LogisticsInputError("This return already has a different received piece count.");
    }
    if (intake.kind === "RETURN_TO_ORIGIN" && intake.shipment.status === "DELIVERED") {
      throw new LogisticsInputError("The courier now reports delivery. Review the shipment before recording this return.");
    }
    if (pieces > intake.expectedPieces) throw new LogisticsInputError("Received pieces exceed the expected count.");
    await tx.returnIntake.updateMany({
      where: { shop, accountId, id: intake.id, status: "EXPECTED" },
      data: { status: "RECEIVED", receivedPieces: pieces, receivedAt: new Date(), receivedBy: actorId },
    });
    // A customer return after delivery changes the khata but not the shipment row, so the sweep would not see it: sync here.
    await syncShipmentKhata(tx, shop, intake.shipmentId);
    return "Physical receipt recorded.";
  });
}

async function inspectionLines(tx: InspectionClient, shop: string, shipmentId: string, orderId: string, id: string) {
  const lines = await tx.merchantOrderLine.findMany({
    where: { orderId, quantity: { gt: 0 } },
    orderBy: { id: "asc" },
    take: inspectionLineLimit + 1,
    select: { externalId: true, title: true, sku: true, quantity: true },
  });
  if (!lines.length || lines.length > inspectionLineLimit) return null;
  const recorded = await tx.returnItemInspection.groupBy({
    by: ["externalLineId"],
    where: { shop, intake: { shipmentId, id: { not: id } } },
    _sum: { restock: true, quarantine: true, dispose: true },
  });
  const byLineId = new Map(recorded.map(({ externalLineId, _sum }) => [externalLineId,
    (_sum.restock ?? 0) + (_sum.quarantine ?? 0) + (_sum.dispose ?? 0),
  ]));
  return lines.map((line) => ({ ...line, remaining: Math.max(0, line.quantity - (byLineId.get(line.externalId) ?? 0)) }));
}

export async function getReturnInspectionLines(shop: string, id: string) {
  const intake = await db.returnIntake.findFirst({
    where: { shop, id, status: "RECEIVED" },
    select: { shipmentId: true, shipment: { select: { orderId: true } } },
  });
  if (!intake) return null;
  return inspectionLines(db, shop, intake.shipmentId, intake.shipment.orderId, id);
}

function readInspectionCounts(form?: FormData) {
  const entries = new Map<string, ReturnItemCounts>();
  if (!form) return entries;
  const seen = new Set<string>();
  for (const [field, value] of form.entries()) {
    if (!field.startsWith("item:")) continue;
    const match = /^item:(restock|quarantine|dispose):(.{1,200})$/.exec(field);
    if (!match || seen.has(field) || seen.size >= inspectionLineLimit * itemDispositions.length
      || typeof value !== "string" || !/^\d{0,10}$/.test(value) || Number(value) > 2_147_483_647) {
      throw new LogisticsInputError("Enter whole, non-negative quantities for the return items.");
    }
    seen.add(field);
    if (Number(value) === 0) continue;
    const disposition = match[1] as ReturnItemDisposition;
    const lineId = match[2];
    const counts = entries.get(lineId) ?? { restock: 0, quarantine: 0, dispose: 0 };
    counts[disposition] = Number(value);
    entries.set(lineId, counts);
  }
  return entries;
}

export function inspectReturn(shop: string, actorId: string, id: string, inspection: string, form?: FormData) {
  if (!inspection || inspection.length > 350) {
    throw new LogisticsInputError("Add condition and quantity notes of at most 350 characters.");
  }
  const submitted = readInspectionCounts(form);
  const noOrderItems = form?.get("noOrderItems") === "yes";
  if (noOrderItems && submitted.size) {
    throw new LogisticsInputError("Clear the item quantities if the parcel contained no items from this order.");
  }
  return logisticsTransaction(async (tx) => {
    const intake = await tx.returnIntake.findFirst({
      where: { shop, id },
      include: { shipment: { select: { orderId: true, status: true } }, inspectedItems: { select: itemCountSelect } },
    });
    if (!intake) throw new LogisticsInputError("Choose a return from this store.");
    if (["INSPECTED", "CLOSED"].includes(intake.status) && intake.inspection === inspection) {
      const sameItems = intake.noOrderItems === noOrderItems && intake.inspectedItems.length === submitted.size && intake.inspectedItems.every((item) => {
        const counts = submitted.get(item.externalLineId);
        return counts && itemDispositions.every((disposition) => counts[disposition] === item[disposition]);
      });
      if (sameItems) return "This inspection is already recorded.";
      throw new LogisticsInputError("This return already has different item inspection quantities.");
    }
    if (intake.status !== "RECEIVED") throw new LogisticsInputError("Receive the parcel before inspecting it.");
    if (returnConflictsWithShipment(intake.kind, intake.status, intake.shipment.status)) throw new LogisticsInputError(returnConflictMessage);
    const lines = noOrderItems ? null : await inspectionLines(tx, shop, intake.shipmentId, intake.shipment.orderId, id);
    if (lines && !submitted.size) throw new LogisticsInputError("Enter returned item quantities or confirm that the parcel contained no items from this order.");
    if (submitted.size && !lines) throw new LogisticsInputError("The inspection lines changed. Reload the return.");
    if (lines && submitted.size) {
      const byLineId = new Map(lines.map((line) => [line.externalId, line]));
      const items = Array.from(submitted, ([externalLineId, counts]) => {
        const line = byLineId.get(externalLineId);
        if (!line || inspectedQuantity(counts) > line.remaining) {
          throw new LogisticsInputError("An item exceeds the remaining order quantity or is unavailable. Reload the return.");
        }
        return { shop, returnId: id, externalLineId, title: line.title, sku: line.sku, ...counts };
      });
      await tx.returnItemInspection.createMany({ data: items });
    }
    await tx.returnIntake.updateMany({
      where: { shop, id, status: "RECEIVED" },
      data: { status: "INSPECTED", inspection, noOrderItems, inspectedAt: new Date(), inspectedBy: actorId },
    });
    return "Inspection recorded.";
  });
}

/**
 * `options.resolveConflict` must be true only for operations or owner users. It lets a conflicted intake
 * (received, but the courier later says delivered or going out again) close with a required resolution note.
 * That close records no stock disposition: any stock handling belongs in the note.
 */
export function closeReturn(
  shop: string, actorId: string, id: string, disposition: string, evidence = "", confirmed = false,
  options: { resolveConflict?: boolean } = {},
) {
  if (evidence.length > 350) throw new LogisticsInputError("Enter a disposition record of at most 350 characters.");
  return logisticsTransaction(async (tx) => {
    const intake = await tx.returnIntake.findFirst({
      where: { shop, id }, include: { inspectedItems: { select: itemCountSelect }, shipment: { select: { status: true } } },
    });
    if (!intake) throw new LogisticsInputError("Choose a return from this store.");
    if (intake.kind === "RETURN_TO_ORIGIN" && (returnConflictsWithShipment(intake.kind, intake.status, intake.shipment.status)
      || intake.disposition === courierConflictDisposition)) {
      const note = evidence.trim();
      const stored = courierConflictPrefix + note;
      if (intake.status === "CLOSED" && intake.disposition === courierConflictDisposition && intake.dispositionEvidence === stored) {
        return "Return already closed.";
      }
      if (!options.resolveConflict) throw new LogisticsInputError(returnConflictMessage);
      if (!note) throw new LogisticsInputError("Enter the courier complaint or ticket reference, or what was agreed, to close this conflict.");
      if (intake.status !== "RECEIVED" && intake.status !== "INSPECTED") throw new LogisticsInputError("This return is already closed.");
      await tx.returnIntake.updateMany({
        where: { shop, id, status: { in: ["RECEIVED", "INSPECTED"] } },
        data: { status: "CLOSED", disposition: courierConflictDisposition, dispositionEvidence: stored, closedAt: new Date(), closedBy: actorId },
      });
      return "Courier conflict resolved and the return closed.";
    }
    const itemSummary = intake.noOrderItems ? "NO_ORDER_ITEMS" : returnItemSummary(intake.inspectedItems);
    if (itemSummary && (!confirmed || !evidence)) {
      throw new LogisticsInputError("Confirm the item dispositions and enter the corresponding stock or handling record.");
    }
    const summary = itemSummary ?? disposition;
    if (!itemSummary && !Object.hasOwn(returnDispositionOptions, summary)) {
      throw new LogisticsInputError("Choose a valid stock disposition.");
    }
    if (intake.status === "CLOSED" && intake.disposition === summary && (intake.dispositionEvidence ?? "") === evidence) {
      return "Return already closed.";
    }
    if (intake.status !== "INSPECTED") throw new LogisticsInputError("Inspect the parcel before recording disposition.");
    await tx.returnIntake.updateMany({
      where: { shop, id, status: "INSPECTED" },
      data: { status: "CLOSED", disposition: summary, dispositionEvidence: evidence || null, closedAt: new Date(), closedBy: actorId },
    });
    return "Return closed with the recorded stock disposition.";
  });
}
