import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { uninstallStore } from "../services/privacy.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await authenticate.webhook(request);
  const occurredAt = new Date(request.headers.get("x-shopify-triggered-at") ?? "");
  await uninstallStore(shop, Number.isFinite(occurredAt.getTime()) ? occurredAt : null);
  return new Response(null, { status: 204 });
};
