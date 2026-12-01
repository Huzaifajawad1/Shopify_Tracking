import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { recordDataRequest, redactCustomerOrders, redactStore } from "../services/privacy.server";

export async function action({ request }: ActionFunctionArgs) {
  const { shop, topic, payload } = await authenticate.webhook(request);
  switch (topic) {
    case "CUSTOMERS_DATA_REQUEST":
      await recordDataRequest(shop, payload);
      break;
    case "CUSTOMERS_REDACT":
      await redactCustomerOrders(shop, payload);
      break;
    case "SHOP_REDACT":
      await redactStore(shop);
      break;
    default:
      return new Response(null, { status: 400 });
  }
  return new Response(null, { status: 204 });
}
