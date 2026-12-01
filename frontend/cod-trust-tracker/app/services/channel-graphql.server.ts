import { classifyGraphqlErrors, graphqlErrorEntries, shopifyErrorCodes, ShopifyRequestError } from "./shopify-errors";

export interface ShopifyGraphqlClient {
  graphql(query: string, options: { variables: Record<string, unknown> }): Promise<Response>;
}

export interface ShopifyPageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface ShopifyConnection<T> {
  nodes: T[];
  pageInfo: ShopifyPageInfo;
}

export async function adminGraphql<T>(
  admin: ShopifyGraphqlClient,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const response = await admin.graphql(query, { variables });
  if (!response.ok) {
    const kind = response.status === 401 || response.status === 403 ? "permission" : response.status === 429 ? "throttled" : "temporary";
    throw new ShopifyRequestError("Shopify did not complete the request.", kind, [`HTTP_${response.status}`]);
  }
  const result: { data?: T; errors?: unknown[] } = await response.json();
  if (result.errors?.length || !result.data) {
    const entries = graphqlErrorEntries(result);
    throw new ShopifyRequestError("Shopify could not return the requested data.", classifyGraphqlErrors(entries), shopifyErrorCodes(result));
  }
  return result.data;
}

export function nextShopifyCursor(pageInfo: ShopifyPageInfo) {
  if (!pageInfo.hasNextPage) return null;
  if (!pageInfo.endCursor) throw new Error("Shopify returned an incomplete page.");
  return pageInfo.endCursor;
}
