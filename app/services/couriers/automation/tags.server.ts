import db from "../../../db.server";
import type { ShopifyGraphqlClient } from "../../channel-graphql.server";
import { classifyGraphqlErrors, classifyShopifyError, graphqlErrorEntries, logShopifyFailure } from "../../shopify-errors";
import { accountSettings } from "../registry.server";

const mutation = `#graphql
  mutation BookingOrderTags($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) {
      node { id }
      userErrors { message }
    }
  }
`;

/** Shopify tags are at most 40 characters and cannot hold commas. */
export function bookingTags(provider: string, trackingNumber: string) {
  const clean = (value: string, max: number) => value.replace(/[^A-Za-z0-9_-]+/g, "").slice(0, max);
  return [`courier:${clean(provider.toLowerCase(), 30)}`, `cn:${clean(trackingNumber, 36)}`];
}

export async function tagOrdersEnabled(shop: string, accountId: string, settings: unknown) {
  if ((accountSettings(settings) as { tagOrders?: unknown }).tagOrders === true) return true;
  const option = await db.bookingAccountOption.findUnique({ where: { shop_accountId: { shop, accountId } }, select: { tagOrders: true } });
  return option?.tagOrders === true;
}

/**
 * Add `courier:<provider>` and `cn:<tracking>` to the Shopify order. Needs the write_orders scope, which
 * shopify.app.toml does not request yet. Returns null on success or a message for the attempt and the log.
 * Never throws: a tag failure must not change a booking.
 */
export async function tagBookedOrder(admin: ShopifyGraphqlClient, orderGid: string, provider: string, trackingNumber: string): Promise<string | null> {
  try {
    const response = await admin.graphql(mutation, { variables: { id: orderGid, tags: bookingTags(provider, trackingNumber) } });
    const body = await response.json().catch(() => null) as {
      data?: { tagsAdd?: { userErrors?: { message: string }[] } | null }; errors?: { message?: string; extensions?: { code?: string } }[];
    } | null;
    if (body?.errors?.length && classifyGraphqlErrors(graphqlErrorEntries(body)) === "permission") {
      return "Order tags need the write_orders access scope. Ask the app owner to add it and re-approve the app.";
    }
    if (!response.ok || body?.errors?.length || !body?.data?.tagsAdd) return "Shopify did not accept the order tags.";
    if (body.data.tagsAdd.userErrors?.length) return "Shopify declined the order tags.";
    return null;
  } catch (error) {
    // admin.graphql throws GraphqlQueryError for ACCESS_DENIED, which is a missing scope and not a connection problem.
    logShopifyFailure("Order tagging failed.", error);
    if (classifyShopifyError(error) === "permission") {
      return "Order tags need the write_orders access scope. Ask the app owner to add it and re-approve the app.";
    }
    return "Shopify could not be reached to add the order tags.";
  }
}
