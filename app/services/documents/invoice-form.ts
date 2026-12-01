import { parseTaxPercent, parseMoneyOrZero, InvoiceError } from "./invoice-math";
import type { LineInput } from "./invoice-math";
import type { InvoiceInput } from "./invoices.server";

export const FORM_LINES = 10;

const field = (form: FormData, name: string) => (typeof form.get(name) === "string" ? String(form.get(name)).trim() : "");

/** Reads the invoice form. Fully blank line rows are skipped. */
export function parseInvoiceForm(form: FormData): InvoiceInput {
  const lines: LineInput[] = [];
  for (let index = 0; index < FORM_LINES; index += 1) {
    const description = field(form, `description${index}`);
    const quantity = field(form, `quantity${index}`);
    const price = field(form, `price${index}`);
    const discount = field(form, `discount${index}`);
    const tax = field(form, `tax${index}`);
    if (!description && !quantity && !price && !discount && !tax) continue;
    const row = index + 1;
    if (!/^\d+$/.test(quantity)) throw new InvoiceError(`Line ${row}: quantity must be a whole number.`);
    lines.push({
      description, quantity: Number(quantity), unitPriceMinor: parseMoneyOrZero(price, `Line ${row} price`),
      discountMinor: parseMoneyOrZero(discount, `Line ${row} discount`), taxRateBp: parseTaxPercent(tax),
    });
  }
  return { partyId: field(form, "partyId"), dueOn: field(form, "dueOn") || null, notes: field(form, "notes"), fbrInvoiceNumber: field(form, "fbrInvoiceNumber"), lines };
}
