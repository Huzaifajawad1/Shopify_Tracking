import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import { Banner, BlockStack, Card, Page, Text } from "@shopify/polaris";
import { InvoiceForm } from "../components/invoice-form";
import { PrivateDownload } from "../components/private-download";
import { LedgerInputError, formatMinor, formatRupees } from "../services/ledger/ledger";
import { deleteDraft, invoicePdf, issueInvoice, listInvoices, loadInvoice, updateDraft, voidInvoice } from "../services/documents/invoices.server";
import { parseInvoiceForm } from "../services/documents/invoice-form";
import { formatTaxRate } from "../services/documents/invoice-math";
import { requireStore } from "../services/store-access.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { session } = await requireStore(request, "finance");
  const id = params.id ?? "";
  if (new URL(request.url).searchParams.get("format") === "pdf") {
    const pdf = await invoicePdf(session.shop, id);
    if (!pdf) throw new Response("Invoice not found.", { status: 404 });
    return new Response(new Uint8Array(pdf.bytes), { headers: {
      "Cache-Control": "private, no-store", "Content-Type": "application/pdf", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename="${pdf.filename}"`,
    } });
  }
  const found = await loadInvoice(session.shop, id);
  if (!found) throw new Response("Invoice not found.", { status: 404 });
  const { invoice } = found;
  return {
    parties: invoice.status === "DRAFT" ? (await listInvoices(session.shop, 1)).parties : [],
    partyName: found.partyName,
    invoice: {
      id: invoice.id, status: invoice.status, number: invoice.number, partyId: invoice.partyId, notes: invoice.notes,
      fbrInvoiceNumber: invoice.fbrInvoiceNumber, voidReason: invoice.voidReason,
      issueDate: invoice.issueDate?.toISOString().slice(0, 10) ?? null, dueOn: invoice.dueOn?.toISOString().slice(0, 10) ?? "",
      subtotalMinor: invoice.subtotalMinor.toString(), taxMinor: invoice.taxMinor.toString(), totalMinor: invoice.totalMinor.toString(),
      lines: invoice.lines.map((line) => ({
        description: line.description, quantity: line.quantity, unitPriceMinor: line.unitPriceMinor.toString(),
        discountMinor: line.discountMinor.toString(), taxRateBp: line.taxRateBp, netMinor: line.netMinor.toString(), taxMinor: line.taxMinor.toString(),
      })),
    },
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "finance");
  const actor = { shop: session.shop, actorId };
  const id = params.id ?? "";
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  try {
    if (intent === "save") { await updateDraft(actor, id, parseInvoiceForm(form)); return { message: "Draft saved." }; }
    if (intent === "issue") { const result = await issueInvoice(actor, id); return { message: result.alreadyIssued ? "Already issued." : `Issued as ${result.number}.` }; }
    if (intent === "void") { await voidInvoice(actor, id, String(form.get("reason") ?? "")); return { message: "Invoice voided and the ledger entry reversed." }; }
    if (intent === "delete") { await deleteDraft(actor, id); return redirect("/app/invoices"); }
    return data({ message: "Choose an action." }, { status: 400 });
  } catch (error) {
    if (error instanceof LedgerInputError) return data({ message: error.message }, { status: 400 });
    throw error;
  }
}

export default function InvoiceDetail() {
  const { invoice, partyName, parties } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  return (
    <Page title={invoice.number ?? "Draft invoice"} subtitle={`${invoice.status} for ${partyName}`} backAction={{ content: "Invoices", url: "/app/invoices" }}>
      <BlockStack gap="400">
        {result?.message ? <Banner>{result.message}</Banner> : null}
        {invoice.status === "DRAFT" ? (
          <Card><BlockStack gap="300">
            <InvoiceForm parties={parties} submitLabel="Save draft" busy={busy} initial={{ ...invoice }} />
            <Form method="post"><button type="submit" name="intent" value="issue" disabled={busy}>Issue invoice (posts to khata)</button></Form>
            <Form method="post"><button type="submit" name="intent" value="delete" disabled={busy}>Delete draft</button></Form>
          </BlockStack></Card>
        ) : (
          <Card><BlockStack gap="200">
            <Text as="p">Issued {invoice.issueDate}. Issued invoices cannot be edited.{invoice.fbrInvoiceNumber ? ` FBR invoice number: ${invoice.fbrInvoiceNumber}.` : ""}</Text>
            <table>
              <thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Discount</th><th>Tax</th><th>Amount</th></tr></thead>
              <tbody>{invoice.lines.map((line, index) => (
                <tr key={index}><td>{line.description}</td><td>{line.quantity}</td><td>{formatMinor(BigInt(line.unitPriceMinor))}</td>
                  <td>{formatMinor(BigInt(line.discountMinor))}</td><td>{line.taxRateBp ? `${formatTaxRate(line.taxRateBp)} (${formatMinor(BigInt(line.taxMinor))})` : "-"}</td><td>{formatMinor(BigInt(line.netMinor))}</td></tr>
              ))}</tbody>
            </table>
            <Text as="p">Subtotal {formatRupees(BigInt(invoice.subtotalMinor))}, tax {formatRupees(BigInt(invoice.taxMinor))}, total {formatRupees(BigInt(invoice.totalMinor))}.</Text>
            {invoice.status === "VOID" ? <Text as="p" tone="critical">Void: {invoice.voidReason}</Text> : (
              <Form method="post">
                <label>Reason <input name="reason" required minLength={3} maxLength={300} /></label>{" "}
                <button type="submit" name="intent" value="void" disabled={busy}>Void invoice</button>
              </Form>
            )}
          </BlockStack></Card>
        )}
        <PrivateDownload url={`/app/invoices/${invoice.id}?format=pdf`} filename={`${invoice.number ?? "invoice-draft"}.pdf`} label="Download PDF" />
      </BlockStack>
    </Page>
  );
}
