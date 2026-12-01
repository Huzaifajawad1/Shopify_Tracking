import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { orderFromWebhook } from "../services/shopify-event";
import { enqueueShopifyOrder } from "../services/shopify-jobs.server";

export async function action({ request }: ActionFunctionArgs) {
  const { shop, topic, payload, webhookId } = await authenticate.webhook(request);
  const orderId = orderFromWebhook(topic, payload);
  if (!orderId) {
    // An order-list reconciliation can recover deliveries that lack a usable ID.
    return new Response(null, { status: 204 });
  }
  const eventId = request.headers.get("x-shopify-event-id") || webhookId;
  if (!eventId || eventId.length > 128) return new Response(null, { status: 400 });

  await enqueueShopifyOrder(shop, eventId, topic, orderId);
  return new Response(null, { status: 204 });
}
