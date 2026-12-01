import { adminGraphql } from "../channel-graphql.server";
import type { ShopifyGraphqlClient } from "../channel-graphql.server";

const fields = `id phone shippingAddress { name phone address1 address2 city province zip }`;
const query = `#graphql
  query OrderRiskSource($id: ID!) {
    order(id: $id) { ${fields} customer { numberOfOrders } }
  }
`;
// Used when the app lacks customer access: the shipping address alone is enough for the checks.
const queryWithoutCustomer = `#graphql
  query OrderRiskSourceBasic($id: ID!) {
    order(id: $id) { ${fields} }
  }
`;

export interface OrderRiskSource {
  phone: string | null;
  name: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  province: string | null;
  zip: string | null;
  customerOrders: number | null;
}

interface Response {
  order: {
    id: string;
    phone: string | null;
    shippingAddress: {
      name: string | null; phone: string | null; address1: string | null; address2: string | null;
      city: string | null; province: string | null; zip: string | null;
    } | null;
    customer?: { numberOfOrders: string | number | null } | null;
  } | null;
}

/** Reads only the fields needed for risk checks. Buyer details are used in memory and never stored. */
export async function readOrderRiskSource(admin: ShopifyGraphqlClient, externalOrderId: string): Promise<OrderRiskSource | null> {
  let data: Response;
  try {
    data = await adminGraphql<Response>(admin, query, { id: externalOrderId });
  } catch {
    data = await adminGraphql<Response>(admin, queryWithoutCustomer, { id: externalOrderId });
  }
  const { order } = data;
  if (!order) return null;
  const address = order.shippingAddress;
  const count = order.customer?.numberOfOrders;
  const parsed = count === null || count === undefined ? null : Number(count);
  return {
    phone: address?.phone || order.phone || null,
    name: address?.name ?? null,
    address1: address?.address1 ?? null,
    address2: address?.address2 ?? null,
    city: address?.city ?? null,
    province: address?.province ?? null,
    zip: address?.zip ?? null,
    customerOrders: parsed !== null && Number.isFinite(parsed) ? parsed : null,
  };
}
