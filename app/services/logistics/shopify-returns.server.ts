import { adminGraphql, nextShopifyCursor } from "../channel-graphql.server";
import type { ShopifyConnection, ShopifyGraphqlClient } from "../channel-graphql.server";
import { isShopifyOrderGid } from "../shopify-event";
import { orderReturnFilters } from "./shopify-returns";
import type { OrderReturnFilter } from "./shopify-returns";

export const shopifyReturnsScope = "read_returns";

interface OrderSummary {
  id: string;
  name: string;
  returnStatus: string;
}

interface ShopifyReturn {
  id: string;
  name: string;
  status: string;
  totalQuantity: number;
  exchangeLineItems: { nodes: { id: string }[] };
  refunds: { nodes: { id: string }[] };
}

export async function loadShopifyReturnOrders(
  admin: ShopifyGraphqlClient,
  filter: OrderReturnFilter,
  after: string | null,
) {
  if (!Object.hasOwn(orderReturnFilters, filter)) throw new Error("Choose a supported return status.");
  const { orders } = await adminGraphql<{ orders: ShopifyConnection<OrderSummary> }>(admin, `#graphql
    query ShopifyReturnOrders($query: String!, $after: String) {
      orders(first: 20, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
        nodes { id name returnStatus }
        pageInfo { hasNextPage endCursor }
      }
    }
  `, { query: `return_status:${filter}`, after });
  return {
    // Shopify can return search warnings alongside results, so verify the status before displaying an order.
    orders: orders.nodes.filter((order) => isShopifyOrderGid(order.id) && order.returnStatus === filter.toUpperCase()),
    next: nextShopifyCursor(orders.pageInfo),
  };
}

export async function loadShopifyOrderReturns(admin: ShopifyGraphqlClient, id: string, after: string | null) {
  if (!isShopifyOrderGid(id)) throw new Error("Choose a valid Shopify order.");
  const { order } = await adminGraphql<{
    order: (OrderSummary & { displayFinancialStatus: string | null; returns: ShopifyConnection<ShopifyReturn> }) | null;
  }>(admin, `#graphql
    query ShopifyOrderReturns($id: ID!, $after: String) {
      order(id: $id) {
        id name returnStatus displayFinancialStatus
        returns(first: 15, after: $after) {
          nodes {
            id name status totalQuantity
            exchangeLineItems(first: 1) { nodes { id } }
            refunds(first: 1) { nodes { id } }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  `, { id, after });
  if (!order || order.id !== id) return null;
  const { returns, ...summary } = order;
  return {
    ...summary,
    returns: returns.nodes.map((entry) => ({
      id: entry.id,
      name: entry.name,
      status: entry.status,
      totalQuantity: entry.totalQuantity,
      hasExchange: entry.exchangeLineItems.nodes.length > 0,
      hasRefundRecord: entry.refunds.nodes.length > 0,
    })),
    next: nextShopifyCursor(returns.pageInfo),
  };
}

export async function loadShopifyCustomerAccounts(admin: ShopifyGraphqlClient) {
  const { shop: { customerAccountsV2 } } = await adminGraphql<{
    shop: {
      customerAccountsV2: {
        customerAccountsVersion: "CLASSIC" | "NEW_CUSTOMER_ACCOUNTS";
        loginLinksVisibleOnStorefrontAndCheckout: boolean;
        url: string | null;
      };
    };
  }>(admin, `#graphql
    query ShopifyReturnCustomerAccounts {
      shop { customerAccountsV2 { customerAccountsVersion loginLinksVisibleOnStorefrontAndCheckout url } }
    }
  `);
  const { customerAccountsVersion, loginLinksVisibleOnStorefrontAndCheckout, url } = customerAccountsV2;
  const accountUrl = url && URL.canParse(url) ? new URL(url) : null;
  return {
    current: customerAccountsVersion === "NEW_CUSTOMER_ACCOUNTS",
    showsLinks: loginLinksVisibleOnStorefrontAndCheckout,
    url: accountUrl?.protocol === "https:" && !accountUrl.username && !accountUrl.password ? accountUrl.href : null,
  };
}
