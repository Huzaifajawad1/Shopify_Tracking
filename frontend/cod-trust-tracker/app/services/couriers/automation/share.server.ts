import { LogisticsInputError } from "../../logistics/inputs";
import db from "../../../db.server";
import { issueTrackingShare } from "../../tracking-share.server";
import { courierProvider } from "../providers";
import { writeBookingLog } from "./log.server";
import { trackingMessage } from "./whatsapp";

/** Create a branded tracking link and the message text. The buyer's number is typed in the browser and never stored. */
export async function createTrackingShareMessage(shop: string, actorId: string, shipmentId: string, appUrl = process.env.SHOPIFY_APP_URL) {
  let origin: string;
  try {
    const url = new URL(appUrl ?? "");
    if (url.protocol !== "https:") throw new Error("HTTPS is required");
    origin = url.origin;
  } catch {
    throw new LogisticsInputError("A public HTTPS app URL is required to issue tracking links.");
  }
  const shipment = await db.shipment.findFirst({
    where: { shop, id: shipmentId, status: { not: "VOIDED" } },
    select: { id: true, orderId: true, trackingNumber: true, provider: true, order: { select: { name: true } } },
  });
  if (!shipment) throw new LogisticsInputError("Choose a shipment that is not voided.");
  const issued = await issueTrackingShare(shop, shipment.id);
  if (!issued) throw new LogisticsInputError("A tracking link could not be created for this shipment.");
  await writeBookingLog({ shop, kind: "SHARE", outcome: "OK", orderId: shipment.orderId, shipmentId, trackingNumber: shipment.trackingNumber, actorId, message: "Created a tracking link for WhatsApp." });
  const link = new URL(`/track/${issued.token}`, origin).toString();
  return {
    link,
    text: trackingMessage({ orderName: shipment.order.name, courierName: courierProvider(shipment.provider).name, trackingNumber: shipment.trackingNumber, link }),
  };
}
