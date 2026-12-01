import { Badge, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { LogisticsFeedback } from "../components/logistics";
import {
  loadShopifyCustomerAccounts, loadShopifyOrderReturns, loadShopifyReturnOrders, shopifyReturnsScope,
} from "../services/logistics/shopify-returns.server";
import { orderReturnFilters, returnOrderAdminUrl } from "../services/logistics/shopify-returns";
import type { OrderReturnFilter } from "../services/logistics/shopify-returns";
import { isShopifyOrderGid } from "../services/shopify-event";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

const route = "/app/returns/shopify";
const returnStatuses: Record<string, string> = {
  REQUESTED: "Requested", OPEN: "Open", CLOSED: "Closed", DECLINED: "Declined", CANCELED: "Canceled",
};

function url(filter: OrderReturnFilter, after?: string | null, order?: string | null) {
  const params = new URLSearchParams({ status: filter });
  if (after) params.set("after", after);
  if (order) params.set("order", order);
  return `${route}?${params}`;
}

async function keepShopifyRedirects<T>(result: Promise<T>): Promise<T | null> {
  try {
    return await result;
  } catch (error) {
    if (error instanceof Response) throw error;
    return null;
  }
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, scopes, role, session: { shop } } = await requireStore(request);
  if (!hasStorePermission(role, "support") && !hasStorePermission(role, "finance") && !hasStorePermission(role, "warehouse")) {
    throw new Response("This action requires a different store role.", { status: 403 });
  }

  const params = new URL(request.url).searchParams;
  const requestedFilter = params.get("status") || "return_requested";
  const orderId = params.get("order");
  const after = params.get("after");
  if (!Object.hasOwn(orderReturnFilters, requestedFilter) || (orderId !== null && !isShopifyOrderGid(orderId)) || (after?.length ?? 0) > 2048) {
    throw new Response("Choose a valid return filter or Shopify order.", { status: 400 });
  }
  const filter = requestedFilter as OrderReturnFilter;
  const [accounts, access, summary] = await Promise.all([
    keepShopifyRedirects(loadShopifyCustomerAccounts(admin)),
    keepShopifyRedirects(scopes.query()),
    orderId ? null : keepShopifyRedirects(loadShopifyReturnOrders(admin, filter, after)),
  ]);
  const canRead = access?.granted.includes(shopifyReturnsScope) ?? false;
  const canRequest = role === "OWNER" && Boolean(access?.optional.includes(shopifyReturnsScope)) && !canRead;
  const details = orderId && canRead ? await keepShopifyRedirects(loadShopifyOrderReturns(admin, orderId, after)) : null;

  return {
    accounts, canRead, canRequest, details, filter, orderId, summary, shop,
    adminOrdersUrl: `https://admin.shopify.com/store/${encodeURIComponent(shop.replace(/\.myshopify\.com$/, ""))}/orders`,
    customerAccountsSettings: role === "OWNER"
      ? `https://admin.shopify.com/store/${encodeURIComponent(shop.replace(/\.myshopify\.com$/, ""))}/settings/customer_accounts`
      : null,
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { scopes } = await requireStore(request, "owner");
  if ((await request.formData()).get("intent") !== "grant") {
    return { error: "Choose a valid Shopify return action." };
  }
  const access = await scopes.query();
  if (access.granted.includes(shopifyReturnsScope)) return { message: "Shopify return details are available." };
  if (!access.optional.includes(shopifyReturnsScope)) {
    return { error: "This Shopify app version does not offer optional return access." };
  }
  await scopes.request([shopifyReturnsScope]);
  return {};
}

export default function ShopifyReturns() {
  const { accounts, canRead, canRequest, details, filter, orderId, summary, shop, adminOrdersUrl, customerAccountsSettings } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const orderAdmin = orderId ? returnOrderAdminUrl(shop, orderId) : null;

  return (
    <Page title="Shopify return requests" backAction={{ content: "Returns", url: "/app/returns" }}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Customer accounts</Text>
            {accounts ? <Text as="p">
              {accounts.current ? "This store uses Shopify customer accounts." : "Switch to the current Shopify customer accounts for self-service returns."}
              {accounts.current && !accounts.showsLinks ? " Sign-in links are hidden on the storefront." : ""}
            </Text> : <Text as="p">Shopify could not return customer account settings.</Text>}
            <Text as="p">Enable Return under Order actions in Shopify. Customers request returns from their orders. Staff approve, exchange, and refund from the Shopify order.</Text>
            <InlineStack gap="200">
              {customerAccountsSettings && <Button url={customerAccountsSettings} target="_blank">Open customer account settings</Button>}
              {accounts?.current && accounts.url && <Button url={accounts.url} target="_blank">Open customer account sign-in</Button>}
              <Button url={adminOrdersUrl} target="_blank">Open Shopify Orders</Button>
            </InlineStack>
            {canRequest && <Form method="post">
              <input type="hidden" name="intent" value="grant" />
              <Button submit disabled={busy}>Allow Shopify return visibility</Button>
            </Form>}
          </BlockStack>
        </Card>
        {orderId ? (
          <Card>
            <BlockStack gap="300">
              <Link to={url(filter)}>Back to return requests</Link>
              <Text as="h2" variant="headingMd">{details?.name ?? "Shopify order"}</Text>
              {orderAdmin && <InlineStack><Button url={orderAdmin} target="_blank">Review order in Shopify</Button></InlineStack>}
              {!canRead ? <Text as="p">Return, exchange, and refund records require optional Shopify return access.</Text>
                : !details ? <Text as="p">Shopify could not provide this order’s return records. Review the order in Shopify.</Text> : (
                <>
                  {details.displayFinancialStatus && <Text as="p">Shopify payment status · {details.displayFinancialStatus.toLowerCase().replaceAll("_", " ")}</Text>}
                  {details.returns.length === 0 && <Text as="p">No returns on this page.</Text>}
                  {details.returns.map((entry) => (
                    <BlockStack gap="100" key={entry.id}>
                      <InlineStack gap="200">
                        <Text as="p" fontWeight="semibold">{entry.name}</Text>
                        <Badge>{returnStatuses[entry.status] ?? "Status unavailable"}</Badge>
                      </InlineStack>
                      <Text as="p">{entry.totalQuantity} return unit(s){entry.hasExchange ? " · Exchange item recorded" : ""}</Text>
                      {entry.hasRefundRecord && <Text as="p">A refund record exists. Verify the payment transaction in Shopify.</Text>}
                    </BlockStack>
                  ))}
                  {details.next && <Link to={url(filter, details.next, orderId)}>More returns for this order</Link>}
                </>
              )}
            </BlockStack>
          </Card>
        ) : (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Orders with returns</Text>
              <InlineStack gap="300">
                {Object.entries(orderReturnFilters).map(([value, label]) => (
                  <Link key={value} aria-current={filter === value ? "page" : undefined} to={url(value as OrderReturnFilter)}>{label}</Link>
                ))}
              </InlineStack>
              {summary ? <>
                {summary.orders.length === 0 && <Text as="p">No matching orders on this page.</Text>}
                {summary.orders.map((order) => (
                  <InlineStack key={order.id} align="space-between" gap="200">
                    <Link to={url(filter, null, order.id)}>{order.name}</Link>
                    <Badge>{orderReturnFilters[filter]}</Badge>
                  </InlineStack>
                ))}
                {summary.next && <Link to={url(filter, summary.next)}>More matching orders</Link>}
              </> : <Text as="p">Shopify could not load the return queue. Open Shopify Orders and use the Customer request filter.</Text>}
            </BlockStack>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
