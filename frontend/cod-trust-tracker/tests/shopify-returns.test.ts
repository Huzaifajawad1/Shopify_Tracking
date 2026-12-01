import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";
import {
  loadShopifyCustomerAccounts, loadShopifyOrderReturns, loadShopifyReturnOrders,
} from "../app/services/logistics/shopify-returns.server";
import { returnOrderAdminUrl } from "../app/services/logistics/shopify-returns";

test("the return queue uses a fixed Shopify status query and keeps the page cursor", async () => {
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /returnStatus/);
      assert.deepEqual(variables, { query: "return_status:return_requested", after: "previous-cursor" });
      return Response.json({ data: { orders: {
        nodes: [
          { id: "gid://shopify/Order/101", name: "#1001", returnStatus: "RETURN_REQUESTED" },
          { id: "gid://shopify/Order/102", name: "#1002", returnStatus: "NO_RETURN" },
        ],
        pageInfo: { hasNextPage: true, endCursor: "next-cursor" },
      } } });
    },
  };
  const queue = await loadShopifyReturnOrders(admin, "return_requested", "previous-cursor");
  assert.deepEqual(queue.orders.map((order) => order.name), ["#1001"]);
  assert.equal(queue.next, "next-cursor");
});

test("order return details distinguish exchange and refund records without assuming that a refund settled", async () => {
  const id = "gid://shopify/Order/101";
  const order = {
    id, name: "#1001", returnStatus: "IN_PROGRESS", displayFinancialStatus: "PARTIALLY_REFUNDED", returns: {
      nodes: [{
        id: "gid://shopify/Return/88", name: "#1001-R1", status: "OPEN", totalQuantity: 2,
        exchangeLineItems: { nodes: [{ id: "gid://shopify/ExchangeLineItem/7" }] },
        refunds: { nodes: [{ id: "gid://shopify/Refund/9" }] },
      }],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  };
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.ok(query.includes("order(id: $id)"));
      assert.ok(!query.includes("customer") && !query.includes("shippingAddress"));
      assert.deepEqual(variables, { id, after: null });
      return Response.json({ data: { order } });
    },
  };
  const details = await loadShopifyOrderReturns(admin, id, null);
  assert.deepEqual(details?.returns, [{
    id: "gid://shopify/Return/88", name: "#1001-R1", status: "OPEN", totalQuantity: 2,
    hasExchange: true, hasRefundRecord: true,
  }]);
  assert.equal(details?.displayFinancialStatus, "PARTIALLY_REFUNDED");
  assert.equal(await loadShopifyOrderReturns({
    async graphql() { return Response.json({ data: { order: { ...order, id: "gid://shopify/Order/102" } } }); },
  }, id, null), null);
  assert.equal(returnOrderAdminUrl("pilot-store.myshopify.com", id), "https://admin.shopify.com/store/pilot-store/orders/101");
  assert.equal(returnOrderAdminUrl("pilot-store.example", id), null);
});

test("customer account setup returns the public Shopify-provided sign-in page", async () => {
  const accounts = await loadShopifyCustomerAccounts({
    async graphql() {
      return Response.json({ data: { shop: { customerAccountsV2: {
        customerAccountsVersion: "NEW_CUSTOMER_ACCOUNTS",
        loginLinksVisibleOnStorefrontAndCheckout: true,
        url: "https://shopify.com/12345/account",
      } } } });
    },
  });
  assert.deepEqual(accounts, { current: true, showsLinks: true, url: "https://shopify.com/12345/account" });
});
