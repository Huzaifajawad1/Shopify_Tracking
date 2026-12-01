import { Form } from "react-router";
import { formatMinor } from "../services/ledger/ledger";
import { FORM_LINES } from "../services/documents/invoice-form";
import { formatTaxRate } from "../services/documents/invoice-math";

export interface FormLine { description: string; quantity: number; unitPriceMinor: string; discountMinor: string; taxRateBp: number }

const money = (minor: string) => (minor === "0" ? "" : formatMinor(BigInt(minor)).replace(/,/g, ""));

export function InvoiceForm({ parties, initial, submitLabel, busy }: {
  parties: { id: string; displayName: string }[];
  initial?: { partyId: string; dueOn: string; notes: string; fbrInvoiceNumber: string; lines: FormLine[] };
  submitLabel: string; busy: boolean;
}) {
  const lines = initial?.lines ?? [];
  return (
    <Form method="post">
      <input type="hidden" name="intent" value="save" />
      <p>
        <label>Party{" "}
          <select name="partyId" required defaultValue={initial?.partyId ?? ""}>
            <option value="" disabled>Choose a khata party</option>
            {parties.map((party) => <option key={party.id} value={party.id}>{party.displayName}</option>)}
          </select>
        </label>{" "}
        <label>Due date <input type="date" name="dueOn" defaultValue={initial?.dueOn ?? ""} /></label>{" "}
        <label>FBR invoice number (optional) <input name="fbrInvoiceNumber" maxLength={60} defaultValue={initial?.fbrInvoiceNumber ?? ""} /></label>
      </p>
      <table>
        <thead><tr><th>Description</th><th>Qty</th><th>Unit price (Rs)</th><th>Discount (Rs)</th><th>Tax %</th></tr></thead>
        <tbody>
          {Array.from({ length: FORM_LINES }, (_, index) => {
            const line = lines[index];
            return (
              <tr key={index}>
                <td><input name={`description${index}`} maxLength={200} aria-label={`Line ${index + 1} description`} defaultValue={line?.description ?? ""} /></td>
                <td><input name={`quantity${index}`} inputMode="numeric" size={5} aria-label={`Line ${index + 1} quantity`} defaultValue={line?.quantity ?? ""} /></td>
                <td><input name={`price${index}`} inputMode="decimal" size={10} aria-label={`Line ${index + 1} unit price`} defaultValue={line ? money(line.unitPriceMinor) : ""} /></td>
                <td><input name={`discount${index}`} inputMode="decimal" size={8} aria-label={`Line ${index + 1} discount`} defaultValue={line ? money(line.discountMinor) : ""} /></td>
                <td><input name={`tax${index}`} inputMode="decimal" size={5} aria-label={`Line ${index + 1} tax percent`} defaultValue={line && line.taxRateBp ? formatTaxRate(line.taxRateBp).replace("%", "") : ""} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p><label>Notes <textarea name="notes" rows={2} maxLength={1000} defaultValue={initial?.notes ?? ""} /></label></p>
      <button type="submit" disabled={busy}>{submitLabel}</button>
    </Form>
  );
}
