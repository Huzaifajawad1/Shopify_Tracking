import { useState } from "react";
import type { ReactNode } from "react";
import { Badge, Banner, Button, Card, Page, Text, BlockStack } from "@shopify/polaris";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, Link, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import { requireStore } from "../services/store-access.server";
import { formatMinorUnits as money } from "../services/channel-money";
import { CsvInputError } from "../services/csv";
import { FinanceInputError } from "../services/finance";
import { AGING_BUCKETS, CourierInvoiceError } from "../services/courier-invoices";
import type { InvoiceHeader } from "../services/courier-invoices";
import { HEADER_FIELDS, confirmInvoiceImport, loadInvoiceList, previewInvoiceImport } from "../services/courier-invoices.server";
import type { InvoiceFormInput } from "../services/courier-invoices.server";
import { financeField, readFinanceCsvFile, readFinanceForm } from "../services/finance.server";
import styles from "../styles/finance.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await requireStore(request, "finance");
  return loadInvoiceList(session.shop);
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, actorId } = await requireStore(request, "finance");
  const actor = { shop: session.shop, actorId };
  try {
    const form = await readFinanceForm(request);
    const text = (name: string) => (typeof form.get(name) === "string" ? String(form.get(name)) : "");
    const header = Object.fromEntries(HEADER_FIELDS.map((key) => [key, text(key)])) as Record<keyof InvoiceHeader, string>;
    const input: InvoiceFormInput = {
      accountId: financeField(form.get("accountId"), "Courier account"), invoiceNumber: text("invoiceNumber"),
      periodStart: text("periodStart"), periodEnd: text("periodEnd"), currency: (text("currency") || "PKR").toUpperCase(), header,
    };
    const csv = await readFinanceCsvFile(form.get("file"));
    if (form.get("intent") === "preview") {
      return { ok: true as const, preview: await previewInvoiceImport(actor, input, csv), message: null };
    }
    if (form.get("intent") === "confirm") {
      const result = await confirmInvoiceImport(actor, input, csv, financeField(form.get("checksum"), "Preview checksum", 64));
      return redirect(`/app/courier-invoices/${result.invoiceId}`);
    }
    throw new CourierInvoiceError("Choose preview or confirm.");
  } catch (error) {
    if (error instanceof CourierInvoiceError || error instanceof FinanceInputError || error instanceof CsvInputError) {
      return data({ ok: false as const, preview: null, message: error.message }, { status: 400 });
    }
    throw error;
  }
};

function Table({ caption, headings, children }: { caption: string; headings: string[]; children: ReactNode }) {
  return (
    <div className={styles.table}>
      <table>
        <caption>{caption}</caption>
        <thead><tr>{headings.map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const TONES: Record<string, "success" | "attention" | "critical" | "info" | undefined> = {
  PAID: "success", PARTIALLY_PAID: "attention", DISPUTED: "critical", POSTED: "info", DRAFT: undefined,
};

function StatusBadge({ status }: { status: string }) {
  return <Badge tone={TONES[status]}>{status.replaceAll("_", " ").toLowerCase()}</Badge>;
}

const TEMPLATE = "tracking_number,cod_amount,delivery_charges,return_charges,gst\nCN-1001,2500.00,150.00,0,24.00\n";

export default function CourierInvoices() {
  const { accounts, invoices, outstanding, review, notInvoiced } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const preview = result?.preview ?? null;
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const accountLabel = new Map(accounts.map((account) => [account.id, account.label]));

  return (
    <Page title="Courier invoices" backAction={{ content: "Finance", url: "/app/finance" }}
      secondaryActions={[
        { content: "Rate cards", url: "/app/courier-invoices/rates" },
        { content: "Export all (CSV)", url: "/app/courier-invoices/export", external: false },
      ]}>
      <BlockStack gap="400">
        <Text as="p">
          Record each invoice or payment advice a courier sends, then record the payments you receive. Courier reported, invoice posted,
          payment recorded and bank verified are tracked as separate states.
        </Text>
        {result && !result.ok && <Banner tone="critical"><p>{result.message}</p></Banner>}

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Outstanding by courier account</Text>
            {outstanding.length === 0 ? <Text as="p">Nothing is outstanding on posted invoices.</Text> : (
              <Table caption="Outstanding and aging (days since period end)" headings={["Account", "Outstanding", ...AGING_BUCKETS.map((bucket) => `${bucket} days`)]}>
                {outstanding.map((row) => (
                  <tr key={`${row.accountId}-${row.currency}`}>
                    <td>{row.label}</td>
                    <td>{money(row.outstandingMinor, row.currency)}</td>
                    {AGING_BUCKETS.map((bucket) => <td key={bucket}>{money(row.aging[bucket], row.currency)}</td>)}
                  </tr>
                ))}
              </Table>
            )}
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Add an invoice</Text>
            <Text as="p">Amounts are in rupees with up to 2 decimals. The header totals must equal the sum of the CSV lines, otherwise the invoice is saved as a draft with the difference shown.</Text>
            <details className={styles.details}>
              <summary>CSV columns and sample</summary>
              <Text as="p">Required: tracking_number (also cn, consignment) and cod_amount (also cod). Optional: delivery_charges (fee), return_charges, gst (tax).</Text>
              <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`} download="courier-invoice-template.csv">Download sample</a>
              <pre className={styles.sample}>{TEMPLATE}</pre>
            </details>
            <Form method="post" encType="multipart/form-data" className={styles.form}>
              <label>Courier account
                <select name="accountId" required defaultValue="">
                  <option value="" disabled>Choose an account</option>
                  {accounts.map((account) => <option key={account.id} value={account.id}>{account.label}</option>)}
                </select>
              </label>
              <div className={styles.inlineForm}>
                <label>Invoice number <input name="invoiceNumber" maxLength={120} required /></label>
                <label>Period start <input name="periodStart" type="date" max={today} required /></label>
                <label>Period end <input name="periodEnd" type="date" max={today} required /></label>
                <label>Currency <input name="currency" defaultValue="PKR" maxLength={3} pattern="[A-Za-z]{3}" required /></label>
              </div>
              <div className={styles.inlineForm}>
                <label>Gross COD collected <input name="grossCodMinor" inputMode="decimal" required /></label>
                <label>Delivery charges <input name="deliveryChargesMinor" inputMode="decimal" defaultValue="0" required /></label>
                <label>Return charges <input name="returnChargesMinor" inputMode="decimal" defaultValue="0" required /></label>
                <label>GST / tax <input name="taxMinor" inputMode="decimal" defaultValue="0" required /></label>
                <label>Other deductions <input name="otherDeductionsMinor" inputMode="decimal" defaultValue="0" required /></label>
                <label>Net payable <input name="netPayableMinor" inputMode="decimal" required /></label>
              </div>
              <label>Invoice lines (CSV) <input name="file" type="file" accept=".csv,text/csv" required /></label>
              {preview && <input type="hidden" name="checksum" value={preview.checksum} />}
              <div className={styles.inlineForm}>
                <button type="submit" name="intent" value="preview" disabled={busy}>Preview</button>
                {preview && <button type="submit" name="intent" value="confirm" disabled={busy}>Confirm import</button>}
              </div>
            </Form>
            {preview && (
              <BlockStack gap="200">
                <Banner tone={preview.reconciliation.balanced ? "success" : "warning"}>
                  <p>
                    {preview.reconciliation.balanced
                      ? "Header totals match the lines. Confirming will post this invoice."
                      : `Header totals differ from the lines by ${money(preview.reconciliation.differenceMinor, preview.currency)} in total. Confirming will save a draft you can correct.`}
                  </p>
                  {!preview.reconciliation.balanced && (
                    <p>
                      Gross {money(preview.reconciliation.differences.gross, preview.currency)}, delivery {money(preview.reconciliation.differences.delivery, preview.currency)},
                      return {money(preview.reconciliation.differences.return, preview.currency)}, tax {money(preview.reconciliation.differences.tax, preview.currency)},
                      net vs components {money(preview.reconciliation.differences.net, preview.currency)}.
                    </p>
                  )}
                </Banner>
                {preview.existing && (
                  <Banner tone={preview.existing.sameContent ? "info" : "critical"}>
                    <p>{preview.existing.sameContent
                      ? "This invoice is already imported; confirming will not change it."
                      : "An invoice with this number already exists with different details. Use a new number for a correction."}</p>
                  </Banner>
                )}
                <Text as="p">
                  {Object.entries(preview.counts).map(([status, count]) => `${count} ${status.replaceAll("_", " ").toLowerCase()}`).join(" · ")}
                  {" · "}checksum {preview.checksum.slice(0, 12)}
                </Text>
                <Table caption="Line preview (first 200)" headings={["Record", "Tracking", "COD", "Match"]}>
                  {preview.lines.map((line) => (
                    <tr key={line.trackingNumber}>
                      <td>{line.sourceLine}</td><td>{line.trackingNumber}</td><td>{money(line.codMinor, preview.currency)}</td>
                      <td>{line.lineStatus.replaceAll("_", " ").toLowerCase()}{line.note ? ` · ${line.note}` : ""}</td>
                    </tr>
                  ))}
                </Table>
              </BlockStack>
            )}
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Invoices</Text>
            {invoices.length === 0 ? <Text as="p">No courier invoices recorded yet.</Text> : (
              <Table caption="Courier invoices" headings={["Invoice", "Account", "Period", "Net payable", "Paid", "Outstanding", "Status"]}>
                {invoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td><Link to={`/app/courier-invoices/${invoice.id}`}>{invoice.invoiceNumber}</Link></td>
                    <td>{invoice.account}</td>
                    <td>{invoice.periodStart} to {invoice.periodEnd}</td>
                    <td>{money(invoice.netPayableMinor, invoice.currency)}</td>
                    <td>{money(invoice.paidMinor, invoice.currency)}</td>
                    <td>{money(invoice.outstandingMinor, invoice.currency)}</td>
                    <td><StatusBadge status={invoice.status} />{invoice.status === "DRAFT" && ` differs by ${money(invoice.differenceMinor, invoice.currency)}`}</td>
                  </tr>
                ))}
              </Table>
            )}
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Needs review</Text>
            <Text as="p">Lines that are unmatched, differ from the shipment COD, or appear on more than one posted invoice. Nothing here is resolved automatically.</Text>
            {review.length === 0 ? <Text as="p">No flagged lines.</Text> : (
              <Table caption="Flagged invoice lines" headings={["Invoice", "Tracking", "Invoice COD", "Flag"]}>
                {review.map((line) => (
                  <tr key={line.id}>
                    <td><Link to={`/app/courier-invoices/${line.invoiceId}`}>{line.invoiceNumber}</Link></td>
                    <td>{line.trackingNumber}</td><td>{money(line.codMinor, line.currency)}</td>
                    <td>{line.lineStatus.replaceAll("_", " ").toLowerCase()}{line.note ? ` · ${line.note}` : ""}</td>
                  </tr>
                ))}
              </Table>
            )}
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Delivered but not invoiced yet (last 90 days)</Text>
            {notInvoiced.length === 0 ? <Text as="p">Every delivered COD shipment is on an invoice.</Text> : (
              <Table caption="Delivered shipments missing from every invoice" headings={["Tracking", "Account", "COD", "Delivered"]}>
                {notInvoiced.map((shipment) => (
                  <tr key={`${shipment.accountId}-${shipment.trackingNumber}`}>
                    <td>{shipment.trackingNumber}</td><td>{accountLabel.get(shipment.accountId) ?? shipment.accountId}</td>
                    <td>{money(shipment.codMinor, shipment.currency)}</td><td>{shipment.deliveredOn}</td>
                  </tr>
                ))}
              </Table>
            )}
          </BlockStack>
        </Card>
        <Button url="/app/finance">Back to Finance</Button>
      </BlockStack>
    </Page>
  );
}
