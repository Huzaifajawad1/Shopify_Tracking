import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Link, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import { Banner, BlockStack, Card, Page, Text } from "@shopify/polaris";
import { InvoiceForm } from "../components/invoice-form";
import { LedgerInputError, formatRupees } from "../services/ledger/ledger";
import { createDraft, listInvoices } from "../services/documents/invoices.server";
import { parseInvoiceForm } from "../services/documents/invoice-form";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await requireStore(request, "finance");
  const { invoices, parties } = await listInvoices(session.shop);
  return {
    parties,
    invoices: invoices.map((row) => ({
      id: row.id, number: row.number, status: row.status, partyName: row.partyName, totalMinor: row.totalMinor.toString(),
      issueDate: row.issueDate?.toISOString().slice(0, 10) ?? null, dueOn: row.dueOn?.toISOString().slice(0, 10) ?? null,
    })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "finance");
  try {
    const created = await createDraft({ shop: session.shop, actorId }, parseInvoiceForm(await request.formData()));
    return redirect(`/app/invoices/${created.id}`);
  } catch (error) {
    if (error instanceof LedgerInputError) return data({ message: error.message }, { status: 400 });
    throw error;
  }
}

export default function Invoices() {
  const { invoices, parties } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  return (
    <Page title="Invoices" subtitle="B2B invoices for khata parties. Retail order invoices are printed from Shopify orders.">
      <BlockStack gap="400">
        {result?.message ? <Banner tone="critical">{result.message}</Banner> : null}
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">New invoice</Text>
            {parties.length === 0 ? <Text as="p">Add a customer in Khata first.</Text> : <InvoiceForm parties={parties} submitLabel="Save draft" busy={navigation.state !== "idle"} />}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">Invoices</Text>
            <table>
              <thead><tr><th>Number</th><th>Party</th><th>Status</th><th>Issued</th><th>Due</th><th>Total</th></tr></thead>
              <tbody>
                {invoices.length === 0 ? <tr><td colSpan={6}>No invoices yet.</td></tr> : null}
                {invoices.map((row) => (
                  <tr key={row.id}>
                    <td><Link to={`/app/invoices/${row.id}`}>{row.number ?? "Draft"}</Link></td><td>{row.partyName}</td><td>{row.status}</td>
                    <td>{row.issueDate ?? ""}</td><td>{row.dueOn ?? ""}</td><td>{formatRupees(BigInt(row.totalMinor))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
