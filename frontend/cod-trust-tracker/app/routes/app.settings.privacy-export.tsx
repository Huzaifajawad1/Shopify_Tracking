import type { LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { requireStore } from "../services/store-access.server";
import { openWhatsAppReply } from "../services/whatsapp-webhook.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "owner");
  const requestId = new URL(request.url).searchParams.get("requestId");
  if (!requestId || !/^\d{1,22}$/.test(requestId)) throw new Response("Invalid request ID", { status: 400 });
  const entry = await db.dataAccessRequest.findUnique({ where: { shop_requestId: { shop, requestId } } });
  if (!entry) throw new Response("Request not found", { status: 404 });
  const orders = await db.merchantOrder.findMany({
    where: { shop, externalId: { in: entry.orderIds } },
    include: {
      lines: true,
      reviewEvents: true,
      codConfirmations: { select: { outcome: true, channel: true, createdAt: true } },
      shipments: { include: { events: true, returns: { include: { inspectedItems: true } }, carrierPayment: true } },
      supportCases: true,
      whatsappDispatch: { select: {
        templateName: true, language: true, status: true, deliveryStatus: true, deliveryAt: true, createdAt: true, replies: true,
      } },
    },
  });

  const exported = orders.map(({ whatsappDispatch, ...order }) => ({
    ...order,
    whatsappDispatch: whatsappDispatch.map((dispatch) => ({
      ...dispatch,
      replies: dispatch.replies.map((reply) => ({ body: openWhatsAppReply(reply), sentAt: reply.sentAt })),
    })),
  }));
  return new Response(JSON.stringify({ requestId, orders: exported }, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="customer-request-${requestId}.json"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
