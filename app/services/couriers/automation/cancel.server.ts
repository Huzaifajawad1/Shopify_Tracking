import { createHash } from "node:crypto";
import db from "../../../db.server";
import { LogisticsInputError } from "../../logistics/inputs";
import { logisticsTransaction } from "../../logistics/shipments.server";
import { shipmentEventCanApply } from "../../logistics/shipment-status";
import { CourierRequestError } from "../http.server";
import { courierProvider, hasCapability } from "../providers";
import { connectorFor } from "../registry.server";
import type { CourierConnector } from "../types";
import { writeBookingLog } from "./log.server";

import { maxBulkCancel } from "../limits";

export { maxBulkCancel };

type AccountRow = { id: string; shop: string; provider: string; status: string; tokenCiphertext: string | null; settings: unknown };
export type CancelDeps = { connectorFor?: (account: AccountRow) => CourierConnector };

export type CancelOutcome = { shipmentId: string; trackingNumber: string; state: "CANCELLED" | "REJECTED" | "REVIEW" | "SKIPPED"; message: string };

const eventKey = (reference: string) => createHash("sha256").update(JSON.stringify(["API", reference])).digest("hex");

async function reviewNote(shop: string, actorId: string, shipment: { id: string; accountId: string; orderId: string; trackingNumber: string }, message: string) {
  const occurredAt = new Date();
  await db.shipmentEvent.createMany({
    data: [{
      shop, shipmentId: shipment.id, accountId: shipment.accountId, eventKey: eventKey(`cancel-review:${occurredAt.toISOString()}`),
      source: "API", status: "BOOKED", occurredAt, actorId, applied: false, note: message.slice(0, 350),
    }],
    skipDuplicates: true,
  });
  await writeBookingLog({ shop, kind: "CANCEL", outcome: "REVIEW", orderId: shipment.orderId, accountId: shipment.accountId, shipmentId: shipment.id, trackingNumber: shipment.trackingNumber, actorId, message });
}

/** Void a BOOKED shipment after the courier confirmed the cancel, and free the order for a new booking. */
async function voidShipment(shop: string, actorId: string, shipmentId: string) {
  return logisticsTransaction(async (tx) => {
    const shipment = await tx.shipment.findFirst({ where: { shop, id: shipmentId } });
    if (!shipment) return false;
    const occurredAt = new Date();
    if (shipment.status !== "BOOKED" || !shipmentEventCanApply(shipment.status, shipment.statusAt, "VOIDED", occurredAt)) return false;
    await tx.shipmentEvent.create({
      data: {
        shop, shipmentId, accountId: shipment.accountId, eventKey: eventKey("cancel-at-courier"), source: "API", status: "VOIDED",
        occurredAt, actorId, applied: true, note: "Cancelled at the courier from this app.",
      },
    });
    await tx.shipment.updateMany({ where: { shop, id: shipmentId, status: "BOOKED" }, data: { status: "VOIDED", statusAt: occurredAt } });
    // The booking attempt would otherwise keep the order locked by the one-live-attempt-per-order index.
    await tx.courierBookingAttempt.updateMany({
      where: { shop, orderId: shipment.orderId, accountId: shipment.accountId, trackingNumber: shipment.trackingNumber, state: "BOOKED" },
      data: { state: "FAILED", errorMessage: "Cancelled at the courier. The order can be booked again." },
    });
    return true;
  });
}

export async function cancelShipmentAtCourier(shop: string, actorId: string, shipmentId: string, deps: CancelDeps = {}): Promise<CancelOutcome> {
  const shipment = await db.shipment.findFirst({ where: { shop, id: shipmentId }, include: { account: true } });
  if (!shipment) throw new LogisticsInputError("Choose a shipment from this store.");
  const base = { shipmentId, trackingNumber: shipment.trackingNumber };
  const skipped = (message: string): CancelOutcome => ({ ...base, state: "SKIPPED", message });
  if (shipment.status === "VOIDED") return skipped("Already cancelled.");
  if (shipment.status !== "BOOKED") return skipped("Only booked shipments that were not handed to the courier can be cancelled.");
  if (shipment.account.status !== "ACTIVE" || !hasCapability(shipment.provider, "cancel")) {
    return skipped(`${courierProvider(shipment.provider).name} cannot cancel through the app. Cancel it in the courier portal and record it as voided.`);
  }
  let connector: CourierConnector;
  try {
    connector = (deps.connectorFor ?? ((account) => connectorFor(account)))(shipment.account);
    if (!connector.cancel) return skipped("This courier connector cannot cancel bookings.");
  } catch (error) {
    if (error instanceof LogisticsInputError) return skipped(error.message);
    throw error;
  }
  try {
    await connector.cancel(shipment.trackingNumber);
  } catch (error) {
    if (error instanceof CourierRequestError && !error.ambiguous) {
      await writeBookingLog({ shop, kind: "CANCEL", outcome: "FAILED", orderId: shipment.orderId, accountId: shipment.accountId, shipmentId, trackingNumber: shipment.trackingNumber, actorId, message: error.message });
      return { ...base, state: "REJECTED", message: error.message };
    }
    const message = "The courier cancel did not finish cleanly. Check the courier portal, then record the shipment as voided or leave it booked.";
    await reviewNote(shop, actorId, shipment, message);
    return { ...base, state: "REVIEW", message };
  }
  let voided = false;
  try {
    voided = await voidShipment(shop, actorId, shipmentId);
  } catch {
    voided = false;
  }
  if (!voided) {
    const message = "The courier cancelled the parcel but the app could not void it. Record it as voided from the shipment.";
    await reviewNote(shop, actorId, shipment, message);
    return { ...base, state: "REVIEW", message };
  }
  await writeBookingLog({ shop, kind: "CANCEL", outcome: "OK", orderId: shipment.orderId, accountId: shipment.accountId, shipmentId, trackingNumber: shipment.trackingNumber, actorId, message: "Cancelled at the courier. The order can be booked again." });
  return { ...base, state: "CANCELLED", message: "Cancelled at the courier. The order can be booked again." };
}

/** Cancel up to 50 shipments one by one. Each result is reported; one failure never stops the rest. */
export async function cancelShipmentsAtCourier(shop: string, actorId: string, shipmentIds: string[], deps: CancelDeps = {}) {
  const ids = [...new Set(shipmentIds)];
  if (ids.length < 1 || ids.length > maxBulkCancel) throw new LogisticsInputError(`Select between 1 and ${maxBulkCancel} shipments to cancel.`);
  const outcomes: CancelOutcome[] = [];
  for (const id of ids) {
    try {
      outcomes.push(await cancelShipmentAtCourier(shop, actorId, id, deps));
    } catch (error) {
      if (!(error instanceof LogisticsInputError)) throw error;
      outcomes.push({ shipmentId: id, trackingNumber: "", state: "SKIPPED", message: error.message });
    }
  }
  return outcomes;
}

export function summarizeCancel(outcomes: CancelOutcome[]) {
  const count = (state: CancelOutcome["state"]) => outcomes.filter((outcome) => outcome.state === state).length;
  const parts = [`${count("CANCELLED")} cancelled`];
  if (count("REJECTED")) parts.push(`${count("REJECTED")} rejected by the courier`);
  if (count("REVIEW")) parts.push(`${count("REVIEW")} need a portal check`);
  if (count("SKIPPED")) parts.push(`${count("SKIPPED")} skipped`);
  const detail = outcomes.find((outcome) => outcome.state !== "CANCELLED");
  return `${parts.join(", ")}.${detail ? ` ${detail.trackingNumber ? `${detail.trackingNumber}: ` : ""}${detail.message}` : ""}`;
}
