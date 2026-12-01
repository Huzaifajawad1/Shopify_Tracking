import type { ShopifyGraphqlClient } from "../channel-graphql.server";

// Same fields as the booking query in couriers/booking.server.ts. Buyer details are read for one
// request and never stored.
const consigneesQuery = `#graphql
  query LabelConsignees($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order {
        id
        name
        phone
        note
        totalWeight
        cancelledAt
        shippingAddress { name phone address1 address2 city province }
      }
    }
  }
`;

export type LiveConsignee = {
  name: string; phone: string; address: string; city: string; note: string; weightGrams: number | null; cancelled: boolean;
};

export class ConsigneeAccessError extends Error {}

const chunkSize = 50;

type OrderNode = {
  id?: string; name?: string; phone: string | null; note: string | null; totalWeight: number | string | null;
  cancelledAt: string | null;
  shippingAddress: {
    name: string | null; phone: string | null; address1: string | null; address2: string | null; city: string | null;
  } | null;
} | null;

import { classifyShopifyError, logShopifyFailure, protectedDataMessage, ShopifyRequestError } from "../shopify-errors";

export const consigneeTemporaryMessage = "Shopify did not return shipping details right now. Try again in a moment.";

export const consigneeDeniedMessage =
  `${protectedDataMessage} Request protected customer data access for this app in the Shopify Partner Dashboard, then try again.`;

/** Returns a map keyed by Shopify order gid. Missing orders are absent from the map. */
export async function fetchConsignees(admin: ShopifyGraphqlClient, externalIds: string[]) {
  const ids = [...new Set(externalIds.filter((id) => /^gid:\/\/shopify\/Order\/\d+$/.test(id)))];
  const result = new Map<string, LiveConsignee>();
  for (let start = 0; start < ids.length; start += chunkSize) {
    const slice = ids.slice(start, start + chunkSize);
    let nodes: OrderNode[];
    try {
      const response = await admin.graphql(consigneesQuery, { variables: { ids: slice } });
      if (!response.ok) throw new ShopifyRequestError("status", classifyShopifyError({ status: response.status }), [`HTTP_${response.status}`]);
      const body: { data?: { nodes: OrderNode[] }; errors?: unknown[] } = await response.json();
      if (body.errors?.length || !body.data) throw body;
      nodes = body.data.nodes;
    } catch (error) {
      // admin.graphql THROWS GraphqlQueryError for ACCESS_DENIED, so thrown and returned refusals share one classifier.
      logShopifyFailure("Consignee read from Shopify failed.", error);
      throw new ConsigneeAccessError(classifyShopifyError(error) === "permission" ? consigneeDeniedMessage : consigneeTemporaryMessage);
    }
    for (const node of nodes) {
      if (!node?.id) continue;
      const address = node.shippingAddress;
      result.set(node.id, {
        name: address?.name?.trim() ?? "",
        phone: (address?.phone || node.phone || "").trim(),
        address: [address?.address1, address?.address2].map((part) => part?.trim()).filter(Boolean).join(", "),
        city: address?.city?.trim() ?? "",
        note: node.note?.trim() ?? "",
        weightGrams: node.totalWeight == null ? null : Number(node.totalWeight) || null,
        cancelled: Boolean(node.cancelledAt),
      });
    }
  }
  return result;
}
