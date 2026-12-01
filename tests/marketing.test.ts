import assert from "node:assert/strict";
import test from "node:test";
import { createCheckoutCode, readCheckoutCodeInput, readCheckoutCodes } from "../app/services/channel-marketing.server";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";

function discountForm() {
  const form = new FormData();
  form.set("code", " dec-20 ");
  form.set("percentage", "20");
  form.set("duration", "7");
  form.set("usageLimit", "50");
  form.set("confirmed", "yes");
  return form;
}

test("checkout discounts validate the redemption limits and require merchant confirmation", () => {
  const form = discountForm();
  assert.deepEqual(readCheckoutCodeInput(form), { code: "DEC-20", percentage: 20, duration: 7, usageLimit: 50 });
  form.set("percentage", "101");
  assert.throws(() => readCheckoutCodeInput(form), /1 to 100 percent/);
  form.set("percentage", "20");
  form.set("usageLimit", "0");
  assert.throws(() => readCheckoutCodeInput(form), /redemption limit/);
  form.set("usageLimit", "50");
  form.delete("confirmed");
  assert.throws(() => readCheckoutCodeInput(form), /Confirm/);
});

test("creates only a bounded Shopify checkout code for one-time purchases", async () => {
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /discountCodeBasicCreate/);
      assert.deepEqual(variables.input, {
        code: "DEC-20", title: "DEC-20",
        startsAt: "2026-11-27T00:00:00.000Z", endsAt: "2026-12-04T00:00:00.000Z",
        usageLimit: 50, appliesOncePerCustomer: true,
        combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
        context: { all: "ALL" },
        customerGets: { value: { percentage: 0.2 }, items: { all: true }, appliesOnOneTimePurchase: true, appliesOnSubscription: false },
      });
      return new Response(JSON.stringify({ data: {
        discountCodeBasicCreate: { codeDiscountNode: { id: "gid://shopify/DiscountCodeNode/1" }, userErrors: [] },
      } }));
    },
  };
  assert.deepEqual(await createCheckoutCode(admin, readCheckoutCodeInput(discountForm()), new Date("2026-11-27Z")), { code: "DEC-20" });
});

test("a Shopify duplicate code is reported without creating another code", async () => {
  const admin: ShopifyGraphqlClient = {
    async graphql() {
      return new Response(JSON.stringify({ data: {
        discountCodeBasicCreate: { codeDiscountNode: null, userErrors: [{ code: "TAKEN" }] },
      } }));
    },
  };
  const result = await createCheckoutCode(admin, readCheckoutCodeInput(discountForm()));
  assert.match(result.error ?? "", /already exists/);
});

test("lists checkout-code metadata without requesting customer data", async () => {
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      assert.match(query, /method:code/);
      assert.doesNotMatch(query, /customerSelection|customers/);
      assert.deepEqual(variables, { after: "previous" });
      return new Response(JSON.stringify({ data: { discountNodes: {
        pageInfo: { hasNextPage: true, endCursor: "next" },
        nodes: [{
          id: "gid://shopify/DiscountNode/1",
          discount: {
            __typename: "DiscountCodeBasic", title: "Promo", summary: "20% off",
            status: "ACTIVE", endsAt: null, usageLimit: 50, asyncUsageCount: 0, codes: { nodes: [{ code: "DEC-20" }] },
          },
        }, { id: "gid://shopify/DiscountNode/2", discount: { __typename: "DiscountCodeApp" } }],
      } } }));
    },
  };
  const result = await readCheckoutCodes(admin, "previous");
  assert.equal(result.codes.length, 1);
  assert.equal(result.codes[0]?.code, "DEC-20");
  assert.equal(result.next, "next");
});
