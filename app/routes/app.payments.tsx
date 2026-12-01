import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, useFetcher, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, DataTable, InlineStack, Page, Select, Text } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import db from "../db.server";
import { Field } from "../components/logistics";
import "../components/logistics.css";
import { formatMinorUnits } from "../services/channel-money";
import { readOrderPayments } from "../services/channel-payments.server";
import { CsvInputError } from "../services/csv";
import { BANK_HEADERS, FinanceInputError } from "../services/finance";
import { readFinanceCsvFile, readFinanceForm } from "../services/finance.server";
import { PREPAID_GATEWAY_HEADERS } from "../services/prepaid-settlements";
import { previewPrepaidSettlements } from "../services/prepaid-settlements.server";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, admin, role } = await requireStore(request, "finance");
  const selected = new URL(request.url).searchParams.get("order") ?? "";
  if (selected.length > 120) throw new Response("Invalid order selection.", { status: 400 });
  const where = { shop: session.shop, paymentMethod: "PREPAID" };
  const [orders, selectedOrder] = await Promise.all([
    db.merchantOrder.findMany({
      where, orderBy: [{ orderDate: "desc" }, { id: "desc" }], take: 50,
      select: { id: true, name: true },
    }),
    selected ? db.merchantOrder.findFirst({
      where: { ...where, id: selected }, select: { id: true, name: true, externalId: true },
    }) : null,
  ]);
  const choices = selectedOrder && !orders.some(({ id }) => id === selectedOrder.id)
    ? [{ id: selectedOrder.id, name: selectedOrder.name }, ...orders] : orders;
  const settingsUrl = role === "OWNER"
    ? `https://admin.shopify.com/store/${encodeURIComponent(session.shop.replace(/\.myshopify\.com$/, ""))}/settings/payments`
    : null;
  const result = { choices, selected, settingsUrl };
  if (selected && !selectedOrder) return { ...result, detail: null, error: "This prepaid order is unavailable." };
  if (!selectedOrder) return { ...result, detail: null, error: null };
  try {
    const detail = await readOrderPayments(admin, selectedOrder.externalId);
    return {
      ...result,
      detail: detail ? { ...detail, shopifyOrderId: selectedOrder.externalId } : null,
      error: detail ? null : "Shopify no longer returned this order.",
    };
  } catch (error) {
    if (error instanceof Response) throw error;
    return { ...result, detail: null, error: "Shopify payment activity is unavailable. Check order access and retry." };
  }
}

export async function action({ request }: ActionFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "finance");
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const form = await readFinanceForm(request, 2);
    if (form.get("intent") !== "preview-settlements") throw new FinanceInputError("Choose a payment action.");
    if (form.getAll("gatewayFile").length !== 1 || form.getAll("bankFile").length > 1) {
      throw new FinanceInputError("Choose one gateway CSV and at most one bank CSV.");
    }
    const gatewayCsv = await readFinanceCsvFile(form.get("gatewayFile"));
    const bank = form.get("bankFile");
    const bankCsv = bank && (typeof bank === "string" || bank.size > 0) ? await readFinanceCsvFile(bank) : undefined;
    return data({ preview: await previewPrepaidSettlements(shop, gatewayCsv, bankCsv) }, { headers });
  } catch (error) {
    if (error instanceof FinanceInputError || error instanceof CsvInputError) return data({ error: error.message }, { status: 400, headers });
    throw error;
  }
}

const gatewayTemplate = [PREPAID_GATEWAY_HEADERS.join(","), "GATEWAY-001,2026-11-25,PKR,ENTRY-001,,250000,0,10000,2000,0,238000"].join("\n");
const bankTemplate = [BANK_HEADERS.join(","), "CREDIT-001,2026-11-26,GATEWAY-001,PKR,238000"].join("\n");

const bankReviewLabels = {
  nonPositiveNet: "No positive payout to match",
  missingReference: "Payout reference missing from bank CSV",
  currencyMismatch: "Bank currency differs",
  ambiguousReference: "Multiple credits share this payout reference and currency",
  amountMismatch: "Bank amount differs from provider net",
  bookedTooEarly: "Credit booked before the payout",
};

function PrepaidSettlementPreview() {
  const fetcher = useFetcher<typeof action>();
  const result = fetcher.data;
  const preview = result && "preview" in result ? result.preview : null;
  const error = result && "error" in result ? result.error : null;
  return (
    <Card>
      <BlockStack gap="300">
        <Text as="h2" variant="headingMd">Prepaid payout preview</Text>
        <Text as="p">Copy the provider’s unique payout reference and amounts into the gateway template. Add the exact Shopify Order GID where you can verify it. Leave that column blank when you only have a provider’s order reference.</Text>
        <Text as="p">Use minor units, such as paisa for PKR, and enter zero for unused amount columns. Supply a masked bank export to find candidate credits. Leave its payout reference blank if the bank only shows a generic description.</Text>
        <InlineStack gap="300">
          <a href={"data:text/csv;charset=utf-8," + encodeURIComponent(gatewayTemplate + "\n")} download="prepaid-gateway-template.csv">Download gateway template</a>
          <a href={"data:text/csv;charset=utf-8," + encodeURIComponent(bankTemplate + "\n")} download="prepaid-bank-template.csv">Download bank template</a>
        </InlineStack>
        <fetcher.Form method="post" encType="multipart/form-data">
          <input type="hidden" name="intent" value="preview-settlements" />
          <InlineStack gap="300" blockAlign="end">
            <Field label="Gateway settlement CSV"><input type="file" name="gatewayFile" accept=".csv,text/csv" required /></Field>
            <Field label="Bank credit CSV (optional)"><input type="file" name="bankFile" accept=".csv,text/csv" /></Field>
            <Button submit loading={fetcher.state !== "idle"}>Preview payouts</Button>
          </InlineStack>
        </fetcher.Form>
        {error && <Banner tone="critical">{error}</Banner>}
        {preview && (
          <BlockStack gap="200">
            <Text as="p">{preview.entryCount} entries across {preview.payoutCount} payouts. {preview.bankFileIncluded ? preview.candidateCount + " exact bank candidates." : "Upload a bank file to compare credits."}</Text>
            <DataTable
              columnContentTypes={["text", "text", "numeric", "numeric", "numeric", "numeric", "numeric", "text", "text"]}
              headings={["Payout reference", "Date", "Captured", "Refunds", "Fees and tax", "Adjustments", "Provider net", "Prepaid order links", "Bank candidate"]}
              rows={preview.payouts.map((payout) => [
                payout.reference, payout.date,
                ...[payout.gross, payout.refunds, payout.fees, payout.adjustment, payout.net].map((amount) => formatMinorUnits(amount, payout.currency)),
                <BlockStack key={payout.reference} gap="100">
                  <Text as="span">{payout.matchedEntries} of {payout.entries} linked</Text>
                  {payout.missingOrderId > 0 && <Text as="span" tone="subdued">{payout.missingOrderId} without an order ID</Text>}
                  {payout.unavailableOrders > 0 && <Text as="span" tone="subdued">{payout.unavailableOrders} with no eligible prepaid order</Text>}
                  {payout.orderCurrencyMismatches > 0 && <Text as="span" tone="subdued">{payout.orderCurrencyMismatches} with a different order currency</Text>}
                </BlockStack>,
                payout.bankCandidate ?? (payout.bankReviewReason ? bankReviewLabels[payout.bankReviewReason] : "—"),
              ])}
              footerContent={"Showing " + preview.payouts.length + " of " + preview.payoutCount + " payouts"}
            />
            {preview.bankFileIncluded && <Text as="p" tone="subdued">Candidates share a unique reference, currency and exact amount, with a credit booked on or after the payout date. Review the source bank statement before posting the settlement.</Text>}
          </BlockStack>
        )}
      </BlockStack>
    </Card>
  );
}

export default function Payments() {
  const result = useLoaderData<typeof loader>();
  const [order, setOrder] = useState(result.selected);
  const navigation = useNavigation();
  return (
    <Page>
      <TitleBar title="Payments" />
      <BlockStack gap="400">
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Prepaid transactions</Text>
            <Text as="p">Shopify order activity shows customer transactions. Preview gateway payouts against independent bank credits below.</Text>
            <Form method="get" action="/app/payments">
              <InlineStack gap="200" blockAlign="end">
                <Select label="Recent prepaid order" name="order" placeholder="Choose an order"
                  value={order} onChange={setOrder} options={result.choices.map(({ id, name }) => ({ value: id, label: name }))} />
                <Button submit disabled={!order || navigation.state !== "idle"}>View transactions</Button>
              </InlineStack>
            </Form>
            {!result.choices.length && <Text as="p" tone="subdued">Sync orders and confirm the prepaid gateway aliases in Orders to see available activity.</Text>}
            <InlineStack gap="300"><Link to="/app/orders">Orders</Link><Link to="/app/finance">Finance</Link></InlineStack>
          </BlockStack>
        </Card>
        {result.error && <Banner tone="warning">{result.error}</Banner>}
        {result.detail && (
          <Card>
            <BlockStack gap="300">
              <InlineStack align="space-between">
                <Text as="h2" variant="headingMd">{result.detail.name}</Text>
                {result.detail.financialStatus && <Badge>{result.detail.financialStatus}</Badge>}
              </InlineStack>
              <Text as="p" tone="subdued" breakWord>Shopify Order GID · {result.detail.shopifyOrderId}</Text>
              {result.detail.truncated && <Banner tone="warning">Shopify returned a partial transaction list. Review the full record in Shopify before using these amounts.</Banner>}
              {result.detail.totals.map((total) => (
                <Text key={total.currency} as="p">
                  Captured {total.captured} · Refunded {total.refunded} · Net transactions {total.net}
                </Text>
              ))}
              {result.detail.transactions.length === 0 && <Text as="p">No transactions recorded for this order.</Text>}
              {result.detail.transactions.map((transaction) => (
                <BlockStack key={transaction.id} gap="100">
                  <InlineStack gap="150" align="space-between">
                    <Text as="p">{transaction.kind} · {transaction.gateway} · {transaction.amount}</Text>
                    <Badge tone={transaction.state === "Failed" ? "critical" : transaction.state === "Pending" ? "attention" : undefined}>{transaction.state}</Badge>
                  </InlineStack>
                  <Text as="p" tone="subdued">
                    {new Date(transaction.date).toLocaleString("en-PK", { timeZone: "Asia/Karachi" })} · Shopify {transaction.id}
                    {transaction.parentId ? ` · Parent ${transaction.parentId}` : ""}
                    {transaction.exclusion ? ` · ${transaction.exclusion}` : ""}
                  </Text>
                </BlockStack>
              ))}
            </BlockStack>
          </Card>
        )}
        <PrepaidSettlementPreview />
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">Payment methods</Text>
            <Text as="p">Activate cash on delivery as a manual payment method in Shopify. Use Finance to verify courier statements against bank credits.</Text>
            <InlineStack gap="200">
              {result.settingsUrl && <Button url={result.settingsUrl} target="_blank">Open Shopify payment settings</Button>}
              <Button url="https://getsafepay.pk/signup" target="_blank">Open a Safepay business account</Button>
              <Button url="https://apps.shopify.com/safepay-checkout-onsite" target="_blank">Safepay card checkout</Button>
              <Button url="https://apps.shopify.com/safepay-alternate-payments" target="_blank">Safepay Checkout Raast</Button>
              <Button url="https://safepay-docs.netlify.app/setup-safepay/operations/settlement-file/" target="_blank">Safepay settlement file guide</Button>
            </InlineStack>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
