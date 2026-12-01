import { adminGraphql, nextShopifyCursor } from "./channel-graphql.server";
import type { ShopifyConnection, ShopifyGraphqlClient } from "./channel-graphql.server";

const discountQuery = `#graphql
  query CommerceCheckoutCodes($after: String) {
    discountNodes(first: 20, after: $after, reverse: true, query: "method:code AND discount_type:percentage,fixed_amount") {
      nodes {
        id
        discount {
          __typename
          ... on DiscountCodeBasic {
            title summary status endsAt usageLimit asyncUsageCount
            codes(first: 1) { nodes { code } }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const discountMutation = `#graphql
  mutation CommerceCreateCheckoutCode($input: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $input) {
      codeDiscountNode { id }
      userErrors { code }
    }
  }
`;

interface AmountOffCode {
  __typename: "DiscountCodeBasic";
  title: string;
  summary: string;
  status: string;
  endsAt: string | null;
  usageLimit: number | null;
  asyncUsageCount: number;
  codes: { nodes: { code: string }[] };
}

export async function readCheckoutCodes(admin: ShopifyGraphqlClient, after: string | null) {
  const result = await adminGraphql<{
    discountNodes: ShopifyConnection<{ id: string; discount: AmountOffCode | { __typename: string } }>;
  }>(admin, discountQuery, { after });
  const next = nextShopifyCursor(result.discountNodes.pageInfo);
  if (next && next === after) throw new Error("Shopify repeated a discount cursor.");
  return {
    codes: result.discountNodes.nodes.flatMap(({ id, discount }) => {
      if (discount.__typename !== "DiscountCodeBasic" || !("codes" in discount)) return [];
      const { codes, ...details } = discount;
      return [{ id, ...details, code: codes.nodes[0]?.code ?? null }];
    }),
    next,
  };
}

function integerEntry(form: FormData, name: string, maximum: number, message: string) {
  const raw = String(form.get(name) ?? "");
  const value = Number(raw);
  if (!/^\d{1,6}$/.test(raw) || value < 1 || value > maximum) throw new Error(message);
  return value;
}

interface CheckoutCodeInput {
  code: string;
  percentage: number;
  duration: number;
  usageLimit: number;
}

export function readCheckoutCodeInput(form: FormData): CheckoutCodeInput {
  const code = String(form.get("code") ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code)) {
    throw new Error("Enter a 3–32 character code using letters, numbers, hyphens, or underscores.");
  }
  const percentage = integerEntry(form, "percentage", 100, "Enter a discount from 1 to 100 percent.");
  const duration = integerEntry(form, "duration", 90, "Enter an expiration from 1 to 90 days.");
  const usageLimit = integerEntry(form, "usageLimit", 100_000, "Enter a redemption limit from 1 to 100,000.");
  if (form.get("confirmed") !== "yes") throw new Error("Confirm the checkout discount settings.");
  return { code, percentage, duration, usageLimit };
}

export async function createCheckoutCode(admin: ShopifyGraphqlClient, entry: CheckoutCodeInput, now = new Date()) {
  const { code, percentage, duration, usageLimit } = entry;
  const endsAt = new Date(now.getTime() + duration * 86_400_000);
  const result = await adminGraphql<{
    discountCodeBasicCreate: { codeDiscountNode: { id: string } | null; userErrors: { code: string | null }[] } | null;
  }>(admin, discountMutation, {
    input: {
      code,
      title: code,
      startsAt: now.toISOString(),
      endsAt: endsAt.toISOString(),
      usageLimit,
      appliesOncePerCustomer: true,
      combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
      context: { all: "ALL" },
      customerGets: {
        value: { percentage: percentage / 100 },
        items: { all: true },
        appliesOnOneTimePurchase: true,
        appliesOnSubscription: false,
      },
    },
  });
  const outcome = result.discountCodeBasicCreate;
  if (outcome?.userErrors.some(({ code }) => code === "TAKEN" || code === "DUPLICATE")) {
    return { error: "This code already exists in Shopify. Check the checkout codes before trying again." };
  }
  if (outcome?.userErrors.length) return { error: "Shopify rejected the discount. Check the code and discount settings." };
  if (!outcome?.codeDiscountNode?.id) throw new Error("Shopify did not confirm discount creation.");
  return { code };
}
