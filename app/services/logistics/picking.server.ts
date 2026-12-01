import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import db from "../../db.server";
import { LogisticsInputError } from "./inputs";
import { logisticsTransaction } from "./shipments.server";

type PickingStore = Pick<Prisma.TransactionClient, "shipment" | "shipmentEvent">;

async function fullOrderPick(store: PickingStore, shop: string, shipmentId: string) {
  const shipment = await store.shipment.findFirst({
    where: { shop, id: shipmentId },
    select: {
      id: true, accountId: true, status: true, trackingNumber: true,
      account: { select: { label: true } },
      order: {
        select: {
          id: true, name: true, readiness: true, cancelledAt: true, fulfillmentStatus: true,
          lines: {
            where: { currentQuantity: { gt: 0 } },
            orderBy: { id: "asc" },
            select: { id: true, title: true, sku: true, variantId: true, currentQuantity: true },
            take: 201,
          },
        },
      },
    },
  });
  if (!shipment) throw new LogisticsInputError("Shipment unavailable for this store.");
  const parcels = await store.shipment.count({
    where: { shop, orderId: shipment.order.id, status: { notIn: ["VOIDED", "RETURNED"] } },
  });
  const { order } = shipment;
  let blocked: string | null = null;
  if (shipment.status !== "BOOKED" || order.cancelledAt || order.readiness !== "READY") {
    blocked = "Use a booked shipment on a ready order.";
  } else if (parcels !== 1 || (order.fulfillmentStatus && order.fulfillmentStatus !== "UNFULFILLED")) {
    blocked = "Verify split or partly fulfilled orders using the quantities assigned in Shopify.";
  } else if (!order.lines.length || order.lines.length > 200) {
    blocked = "This checklist needs between 1 and 200 current order lines.";
  }

  const checklistHash = createHash("sha256").update(JSON.stringify(
    order.lines.map((line) => [line.id, line.sku, line.currentQuantity]),
  )).digest("hex");
  return { shipment, blocked, checklistHash };
}

export async function getPickChecklist(shop: string, shipmentId: string) {
  const { shipment, blocked, checklistHash } = await fullOrderPick(db, shop, shipmentId);
  const prior = await db.shipmentEvent.findUnique({
    where: { shop_shipmentId_eventKey: { shop, shipmentId, eventKey: `pick:${checklistHash}` } },
    select: { occurredAt: true },
  });
  return { shipment, blocked, checklistHash, checkedAt: prior?.occurredAt ?? null };
}

export function recordPickCheck(shop: string, actorId: string, shipmentId: string, expectedHash: string, form: FormData) {
  return logisticsTransaction(async (tx) => {
    const { shipment, blocked, checklistHash } = await fullOrderPick(tx, shop, shipmentId);
    if (blocked) throw new LogisticsInputError(blocked);
    if (checklistHash !== expectedHash) {
      throw new LogisticsInputError("The order quantities changed. Reload the checklist.");
    }
    let pieces = 0;
    for (const line of shipment.order.lines) {
      const entered = form.get(`picked:${line.id}`);
      if (typeof entered !== "string" || !/^\d{1,10}$/.test(entered) || Number(entered) !== line.currentQuantity) {
        throw new LogisticsInputError("Enter the exact picked quantity for every line before saving.");
      }
      pieces += line.currentQuantity;
    }
    const eventKey = `pick:${checklistHash}`;
    const prior = await tx.shipmentEvent.findUnique({
      where: { shop_shipmentId_eventKey: { shop, shipmentId, eventKey } },
      select: { id: true },
    });
    if (prior) return "This checklist is already verified.";
    await tx.shipmentEvent.create({
      data: {
        shop, shipmentId, accountId: shipment.accountId, eventKey, source: "PICK_CHECK", status: shipment.status,
        actorId, occurredAt: new Date(), applied: false, evidenceChecksum: checklistHash,
        note: `Pick check verified ${pieces} item(s) across ${shipment.order.lines.length} line(s).`,
      },
    });
    return "Picked quantities verified.";
  });
}
