import { useState } from "react";
import type { ReactNode } from "react";
import { Badge, Banner, Button, Card, Link, Page, Text, BlockStack } from "@shopify/polaris";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { requireStore } from "../services/store-access.server";
import { formatMinorUnits as money } from "../services/channel-money";
import { FinanceInputError } from "../services/finance";
import { CourierInvoiceError, HEADER_FIELDS } from "../services/courier-invoices";
import type { InvoiceHeader } from "../services/courier-invoices";
import {
  loadInvoiceDetail, postInvoice, recordInvoicePayment, setInvoiceDispute, updateDraftHeader,
} from "../services/courier-invoices.server";
import { financeField } from "../services/finance.server";
import styles from "../styles/finance.module.css";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await requireStore(request, "finance");
  const detail = await loadInvoiceDetail(session.shop, (params.id ?? "").slice(0, 120));
  if (!detail) throw new Response("Invoice not found.", { status: 404 });
  return detail;
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { session, actorId } = await requireStore(request, "finance");
  const actor = { shop: session.shop, actorId };
  const invoiceId = (params.id ?? "").slice(0, 120);
  try {
    const form = await request.formData();
    const text = (name: string) => (typeof form.get(name) === "string" ? String(form.get(name)) : "");
    switch (form.get("intent")) {
      case "recordPayment":
        await recordInvoicePayment(actor, {
          invoiceId, paidOn: text("paidOn"), amount: text("amount"), reference: text("reference"),
          bankTransactionId: text("bankTransactionId") || null,
        });
        return { ok: true, message: "Payment recorded." };
      case "dispute":
        await setInvoiceDispute(actor, invoiceId, true, financeField(form.get("note"), "Dispute note", 500));
        return { ok: true, message: "Invoice marked as disputed." };
      case "resolveDispute":
        await setInvoiceDispute(actor, invoiceId, false, text("note"));
        return { ok: true, message: "Dispute cleared." };
      case "post":
        await postInvoice(actor, invoiceId);
        return { ok: true, message: "Invoice posted." };
      case "updateHeader": {
        const header = Object.fromEntries(HEADER_FIELDS.map((key) => [key, text(key)])) as Record<keyof InvoiceHeader, string>;
        const result = await updateDraftHeader(actor, invoiceId, header);
        return { ok: true, message: result.balanced ? "Header saved and it now matches the lines. You can post the invoice." : "Header saved; it still differs from the lines." };
      }
      default:
        throw new CourierInvoiceError("Choose an invoice action.");
    }
  } catch (error) {
    if (error instanceof CourierInvoiceError || error instanceof FinanceInputError) {
      return data({ ok: false, message: error.message }, { status: 400 });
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

function rupees(minor: string) {
  const negative = minor.startsWith("-");
  const digits = (negative ? minor.slice(1) : minor).padStart(3, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

const LABELS: Record<keyof InvoiceHeader, string> = {
  grossCodMinor: "Gross COD collected", deliveryChargesMinor: "Delivery charges", returnChargesMinor: "Return charges",
  taxMinor: "GST / tax", otherDeductionsMinor: "Other deductions", netPayableMinor: "Net payable",
};

export default function CourierInvoiceDetail() {
  const invoice = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const c = invoice.currency;
  const draft = invoice.status === "DRAFT";
  const flagged = invoice.lines.filter((line) => line.lineStatus !== "MATCHED").length;

  return (
    <Page title={`Invoice ${invoice.invoiceNumber}`} backAction={{ content: "Courier invoices", url: "/app/courier-invoices" }}
      secondaryActions={[{ content: "Export CSV", url: `/app/courier-invoices/export?invoice=${invoice.id}` }]}>
      <BlockStack gap="400">
        {result && <Banner tone={result.ok ? "success" : "critical"}><p>{result.message}</p></Banner>}
        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">Summary <Badge tone={invoice.status === "PAID" ? "success" : invoice.status === "DISPUTED" ? "critical" : undefined}>{invoice.status.replaceAll("_", " ").toLowerCase()}</Badge></Text>
            <Text as="p">{invoice.account} · {invoice.periodStart} to {invoice.periodEnd} · entered by {invoice.createdBy} on {invoice.createdAt}</Text>
            <Text as="p">
              Courier reported net {money(invoice.header.netPayableMinor, c)} · Payments recorded {money(invoice.paidMinor, c)} ·
              Outstanding {money(invoice.outstandingMinor, c)} · Bank verified {money(invoice.payments.filter((p) => p.bankVerified).reduce((t, p) => t + BigInt(p.amountMinor), 0n).toString(), c)}
            </Text>
            <Text as="p" tone="subdued" breakWord>Source checksum {invoice.sourceChecksum}</Text>
            {invoice.disputeNote && <Banner tone="warning"><p>Dispute note: {invoice.disputeNote}</p></Banner>}
            {draft && (
              <Banner tone="warning">
                <p>Draft: the header differs from the lines by {money(invoice.reconciliation.differenceMinor, c)} in total
                  (gross {money(invoice.reconciliation.differences.gross, c)}, delivery {money(invoice.reconciliation.differences.delivery, c)},
                  return {money(invoice.reconciliation.differences.return, c)}, tax {money(invoice.reconciliation.differences.tax, c)},
                  net vs components {money(invoice.reconciliation.differences.net, c)}).</p>
              </Banner>
            )}
            <Table caption="Header totals" headings={["Component", "Header"]}>
              {(Object.keys(LABELS) as (keyof InvoiceHeader)[]).map((key) => (
                <tr key={key}><td>{LABELS[key]}</td><td>{money(invoice.header[key], c)}</td></tr>
              ))}
            </Table>
            {draft && (
              <>
                <Form method="post" className={styles.form}>
                  <input type="hidden" name="intent" value="updateHeader" />
                  <div className={styles.inlineForm}>
                    {HEADER_FIELDS.map((key) => (
                      <label key={key}>{LABELS[key]} <input name={key} inputMode="decimal" defaultValue={rupees(invoice.header[key])} required /></label>
                    ))}
                  </div>
                  <Button submit disabled={busy}>Correct header totals</Button>
                </Form>
                <Form method="post">
                  <input type="hidden" name="intent" value="post" />
                  <Button submit disabled={busy || !invoice.reconciliation.balanced}>Post invoice</Button>
                </Form>
              </>
            )}
          </BlockStack>
        </Card>

        {!draft && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Payments</Text>
              {invoice.payments.length > 0 && (
                <Table caption="Payments recorded" headings={["Date", "Reference", "Amount", "Bank verified"]}>
                  {invoice.payments.map((payment) => (
                    <tr key={payment.id}>
                      <td>{payment.paidOn}</td><td>{payment.reference}</td><td>{money(payment.amountMinor, c)}</td>
                      <td>{payment.bankVerified ?? "Not linked to a bank credit"}</td>
                    </tr>
                  ))}
                </Table>
              )}
              {BigInt(invoice.outstandingMinor) > 0n ? (
                <Form method="post" className={styles.form}>
                  <input type="hidden" name="intent" value="recordPayment" />
                  <div className={styles.inlineForm}>
                    <label>Date received <input name="paidOn" type="date" max={today} required /></label>
                    <label>Amount (rupees) <input name="amount" inputMode="decimal" required /></label>
                    <label>Bank reference <input name="reference" maxLength={120} required /></label>
                  </div>
                  <label>Link imported bank credit (optional)
                    <select name="bankTransactionId" defaultValue="">
                      <option value="">Not linked</option>
                      {invoice.creditChoices.map((credit) => <option key={credit.id} value={credit.id}>{credit.label} {money(credit.amountMinor, c)}</option>)}
                    </select>
                  </label>
                  <Button submit disabled={busy}>Record payment</Button>
                </Form>
              ) : <Text as="p">No balance remains to be paid.</Text>}
              <Form method="post" className={styles.form}>
                <input type="hidden" name="intent" value={invoice.status === "DISPUTED" ? "resolveDispute" : "dispute"} />
                <label>{invoice.status === "DISPUTED" ? "Resolution note" : "Dispute note"} <input name="note" maxLength={500} required={invoice.status !== "DISPUTED"} /></label>
                <Button submit disabled={busy}>{invoice.status === "DISPUTED" ? "Clear dispute" : "Mark as disputed"}</Button>
              </Form>
            </BlockStack>
          </Card>
        )}

        <Card>
          <BlockStack gap="200">
            <Text as="h2" variant="headingMd">Freight check</Text>
            {invoice.freightTotals ? (
              <>
                <Text as="p">
                  Expected freight {money(invoice.freightTotals.expectedMinor, c)} · Charged {money(invoice.freightTotals.chargedMinor, c)} ·
                  Difference {money(invoice.freightTotals.differenceMinor, c)} · {invoice.freightTotals.flaggedLines} of {invoice.freightTotals.checkedLines} checked
                  lines differ by more than {money(invoice.freightTotals.toleranceMinor, c)} · {invoice.freightTotals.uncheckedLines} lines could not be priced.
                </Text>
                <Text as="p" tone="subdued">
                  Expected = weight slab + COD fee + fuel surcharge from your own rate card, each rounded half up per line, compared with the delivery
                  charge (tax and return charges excluded). Totals cover checked lines only. Weight comes from the order&apos;s booking preference, then the account default weight.
                </Text>
              </>
            ) : (
              <Text as="p">No rate card for this courier account. <Link url="/app/courier-invoices/rates">Enter your rate card</Link> to check freight.</Text>
            )}
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Lines ({invoice.lines.length}, {flagged} flagged)</Text>
            <Table caption="Invoice lines" headings={["Tracking", "Order", "COD", "Delivery", ...(invoice.freightTotals ? ["Expected freight"] : []), "Return", "Tax", "Flag", "Invoiced / paid"]}>
              {invoice.lines.map((line) => (
                <tr key={line.id}>
                  <td>{line.trackingNumber}</td><td>{line.orderName ?? "-"}</td>
                  <td>{money(line.codMinor, c)}</td><td>{money(line.deliveryChargeMinor, c)}</td>
                  {invoice.freightTotals && (
                    <td>
                      {line.freight?.expectedMinor ? money(line.freight.expectedMinor, c) : "Not checked"}
                      {line.freight && line.freight.status !== "OK" && line.freight.status !== "UNCHECKED" && line.freight.differenceMinor
                        ? ` · ${line.freight.status === "OVERCHARGED" ? "overcharged" : "undercharged"} by ${money(line.freight.differenceMinor.replace("-", ""), c)}`
                        : ""}
                      {line.freight?.reason ? ` · ${line.freight.reason}` : ""}
                      {line.freight?.weightGrams ? ` · ${line.freight.weightGrams} g (${line.freight.weightSource})` : ""}
                    </td>
                  )}
                  <td>{money(line.returnChargeMinor, c)}</td><td>{money(line.taxMinor, c)}</td>
                  <td>{line.lineStatus === "MATCHED" ? "Matched" : `${line.lineStatus.replaceAll("_", " ").toLowerCase()}${line.note ? ` · ${line.note}` : ""}`}</td>
                  <td>{invoice.status === "PAID" ? "Invoiced, invoice paid" : draft ? "Draft" : "Invoiced, unpaid or partly paid"}</td>
                </tr>
              ))}
            </Table>
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Delivered in this period but not invoiced yet</Text>
            {invoice.notInvoiced.length === 0 ? <Text as="p">None.</Text> : (
              <Table caption="Missing from every invoice" headings={["Tracking", "COD", "Delivered"]}>
                {invoice.notInvoiced.map((shipment) => (
                  <tr key={shipment.trackingNumber}><td>{shipment.trackingNumber}</td><td>{money(shipment.codMinor, shipment.currency)}</td><td>{shipment.deliveredOn}</td></tr>
                ))}
              </Table>
            )}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
