import db from "../../db.server";
import { LogisticsInputError, trackingReference } from "../logistics/inputs";
import { openReturn, receiveReturn } from "../logistics/returns.server";
import { normalizeScan } from "./scan";

export const returnScanStatuses = ["RETURN_IN_TRANSIT", "RETURNED", "DELIVERY_FAILED"] as const;

export type ReturnScanOutcome = {
  state: "received" | "already_received" | "not_found" | "not_returning" | "error";
  message: string;
  trackingNumber?: string;
  orderName?: string;
};

/**
 * Create the return intake when none exists, then record physical receipt, using the existing
 * returns service. `pieces` blank means every piece on the shipment.
 */
export async function scanReturnIn(
  shop: string, actorId: string, accountId: string, rawCode: string, pieces?: number,
): Promise<ReturnScanOutcome> {
  const code = normalizeScan(rawCode);
  if (!code) return { state: "error", message: "Scan or type a tracking number." };
  let tracking: string;
  try {
    tracking = trackingReference(code);
  } catch {
    return { state: "not_found", message: "This is not a valid tracking number." };
  }
  const shipment = await db.shipment.findFirst({
    where: { shop, accountId, trackingNumber: tracking },
    select: { id: true, status: true, pieces: true, order: { select: { name: true } } },
  });
  if (!shipment) return { state: "not_found", message: "No shipment in this courier account matches this scan.", trackingNumber: tracking };
  const base = { trackingNumber: tracking, orderName: shipment.order.name };
  if (!(returnScanStatuses as readonly string[]).includes(shipment.status)) {
    return { state: "not_returning", message: `${tracking} is not marked as returning (status ${shipment.status}).`, ...base };
  }
  const existing = await db.returnIntake.findFirst({
    where: { shop, accountId, reference: tracking },
    select: { status: true, expectedPieces: true },
  });
  if (existing && existing.status !== "EXPECTED") {
    return { state: "already_received", message: `${tracking} was already received.`, ...base };
  }
  const count = pieces ?? existing?.expectedPieces ?? shipment.pieces;
  try {
    if (!existing) {
      await openReturn(shop, actorId, shipment.id, "", "Scanned in at warehouse", count, { physicalScan: true });
    }
    const message = await receiveReturn(shop, actorId, accountId, tracking, count);
    const note = shipment.status === "DELIVERY_FAILED" && !message.includes("already")
      ? " The courier has not marked it returning yet, and its shipment status is unchanged."
      : "";
    return { state: message.includes("already") ? "already_received" : "received", message: `${tracking}: ${message}${note}`, ...base };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { state: "error", message: error.message, ...base };
    throw error;
  }
}
