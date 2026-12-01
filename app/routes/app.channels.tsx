import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { Field, LogisticsFeedback, TrackingTimestamp } from "../components/logistics";
import "../components/logistics.css";
import { formatMinorUnits } from "../services/channel-money";
import { CsvInputError, MAX_CSV_BYTES } from "../services/csv";
import { importMarketplaceOrders } from "../services/marketplace-import.server";
import {
  marketplaceColumns, marketplaceFulfillmentStatuses, marketplacePaymentMethods,
  marketplacePaymentStatuses, marketplaceRowLimit, marketplaceTemplate,
} from "../services/marketplace-import";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request);
  const orders = await db.merchantOrder.findMany({
    where: { shop: session.shop, externalId: { startsWith: "marketplace:" } },
    select: {
      id: true, name: true, totalMinor: true, currency: true, paymentMethod: true,
      paymentStatus: true, fulfillmentStatus: true, sourceUpdatedAt: true, cancelledAt: true,
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: 20,
  });
  return {
    canImport: hasStorePermission(role, "operations"),
    orders: orders.map(({ totalMinor, ...order }) => ({ ...order, amount: formatMinorUnits(totalMinor.toString(), order.currency) })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session } = await requireStore(request, "operations");
  if (Number(request.headers.get("Content-Length") || 0) > MAX_CSV_BYTES + 50_000) {
    return { error: "Choose a CSV file of 1 MB or less." };
  }
  try {
    const form = await request.formData();
    const csv = form.get("orders");
    if (!csv || typeof csv === "string" || csv.size === 0 || csv.size > MAX_CSV_BYTES) {
      return { error: "Choose a nonempty CSV file of 1 MB or less." };
    }
    const result = await importMarketplaceOrders(session.shop, await csv.text());
    return {
      message: `Read ${result.rows} line rows. Added ${result.created} orders, updated ${result.updated}, and skipped ${result.duplicates} duplicates and ${result.stale} older versions.`,
    };
  } catch (error) {
    if (error instanceof CsvInputError) return { error: error.message };
    throw error;
  }
}

export default function Channels() {
  const { canImport, orders } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";

  return (
    <Page title="Marketplace orders">
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        {canImport && (
          <Card>
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center" gap="300">
                <Text as="h2" variant="headingMd">Import order CSV</Text>
                <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(marketplaceTemplate)}`} download="marketplace-orders-template.csv">
                  Download CSV template
                </a>
              </InlineStack>
              <Text as="p">Use one row per line item. Include all current lines for each order, repeat its order fields, and keep the original order and line IDs across exports. The limit is {marketplaceRowLimit} rows per file.</Text>
              <Form method="post" encType="multipart/form-data" className="logistics-form-grid">
                <Field label="Marketplace orders CSV">
                  <input type="file" name="orders" accept=".csv,text/csv" required />
                </Field>
                <Button submit variant="primary" disabled={busy}>Import orders</Button>
              </Form>
              <details>
                <summary>CSV format</summary>
                <BlockStack gap="200">
                  <Text as="p">{marketplaceColumns.join(", ")}</Text>
                  <Text as="p">Use a channel slug such as daraz. Order and line IDs accept letters, digits, dots, underscores and dashes. Use ISO timestamps with a timezone and three-letter currency codes. Enter money in integer minor units, such as 220000 for PKR 2,200. Leave city, SKU, and cancellation timestamp blank when unavailable. Keep buyer contact details out of the file.</Text>
                  <Text as="p">Payment method values are {marketplacePaymentMethods.join(", ")}. Payment status values are {marketplacePaymentStatuses.join(", ")}. Fulfillment values are {marketplaceFulfillmentStatuses.join(", ")}.</Text>
                  <Text as="p">Use the marketplace update time as source_updated_at. A newer snapshot replaces the order values and line items. Repeated or older snapshots are skipped. If the timestamp matches a saved snapshot with different values, the import stops.</Text>
                </BlockStack>
              </details>
            </BlockStack>
          </Card>
        )}
        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between" gap="300">
              <Text as="h2" variant="headingMd">Recent marketplace orders</Text>
              <Link to="/app/orders">Orders workspace</Link>
            </InlineStack>
            {!orders.length ? <Text as="p">No marketplace orders imported.</Text> : (
              <div className="logistics-table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Order</th><th scope="col">Amount</th><th scope="col">Payment</th>
                      <th scope="col">Fulfillment</th><th scope="col">Source update</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((order) => (
                      <tr key={order.id}>
                        <td>{order.name}{order.cancelledAt ? " · Cancelled" : ""}</td>
                        <td>{order.amount}</td>
                        <td>{order.paymentMethod} · {order.paymentStatus}</td>
                        <td>{order.fulfillmentStatus || "Unknown"}</td>
                        <td><TrackingTimestamp value={order.sourceUpdatedAt} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
