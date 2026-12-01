import type { ActionFunctionArgs } from "react-router";
import db from "../db.server";
import { safeCsv } from "../services/finance";
import { CourierRequestError } from "../services/couriers/postex.server";
import { connectorForAccount } from "../services/logistics/courier-accounts.server";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { readBookingBatch, shipmentById, startBookingBatch } from "../services/logistics/shipments.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

function attachment(filename: string, contentType: string) {
  return {
    "Content-Type": contentType,
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, role, actorId } = await requireStore(request, "warehouse");
  const form = await request.formData();
  const shop = session.shop;
  const intent = textField(form, "intent");
  try {
    if (intent === "start_booking" || intent === "booking_worksheet") {
      if (!hasStorePermission(role, "operations")) throw new Response("This action requires an operations role.", { status: 403 });
      const batchId = textField(form, "batchId");
      const orders = intent === "start_booking"
        ? await startBookingBatch(shop, actorId, textField(form, "accountId"), batchId, form.get("includePos") === "1")
        : await readBookingBatch(shop, batchId);
      if (!orders.length) throw new LogisticsInputError("This booking batch has no outstanding orders.");
      const header = ["order_ref", "order_name", "destination_city", "currency", "order_value_minor", "payment_method", "payment_status", "booking_reference"];
      const rows = orders.map((order) => [
        order.orderId, order.orderName, order.destinationCity || "", order.currency, order.orderValueMinor.toString(),
        order.paymentMethod, order.paymentStatus, order.bookingReference,
      ]);
      return new Response(safeCsv([header, ...rows]), {
        headers: attachment(`courier-booking-${batchId}.csv`, "text/csv; charset=utf-8"),
      });
    }
    if (intent === "label") {
      const shipment = await shipmentById(shop, textField(form, "shipmentId"));
      const connector = connectorForAccount(shipment.account, "label");
      const bytes = await connector.label?.([shipment.trackingNumber]);
      if (!bytes) throw new LogisticsInputError("This courier does not provide labels through the app.");
      return new Response(bytes, { headers: attachment(`${shipment.provider.toLowerCase()}-${shipment.trackingNumber}.pdf`, "application/pdf") });
    }
    if (intent === "manifest") {
      const accountId = textField(form, "accountId");
      const shipmentIds = [...new Set(form.getAll("shipments").filter((id): id is string => typeof id === "string"))];
      if (!shipmentIds.length || shipmentIds.length > 100) throw new LogisticsInputError("Select 1–100 shipments.");
      const shipments = await db.shipment.findMany({
        where: { shop, accountId, id: { in: shipmentIds }, status: { in: ["BOOKED", "DISPATCHED"] } },
        select: {
          order: { select: { name: true } }, provider: true, trackingNumber: true, pieces: true,
          currency: true, codMinor: true, status: true,
        },
        orderBy: { trackingNumber: "asc" },
      });
      if (shipments.length !== shipmentIds.length) {
        throw new LogisticsInputError("Select booked or dispatched shipments from the same account.");
      }
      const header = ["order", "provider", "tracking_number", "pieces", "currency", "cod_minor", "status"];
      const rows = shipments.map((shipment) => [
        shipment.order.name, shipment.provider, shipment.trackingNumber, String(shipment.pieces),
        shipment.currency, shipment.codMinor.toString(), shipment.status,
      ]);
      return new Response(safeCsv([header, ...rows]), {
        headers: attachment("shipment-handoff.csv", "text/csv; charset=utf-8"),
      });
    }
    return Response.json({ error: "Choose a valid download." }, { status: 400 });
  } catch (error) {
    if (error instanceof LogisticsInputError || error instanceof CourierRequestError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
