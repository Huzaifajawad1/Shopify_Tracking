import assert from "node:assert/strict";
import { test } from "node:test";
import { computeLine, computeTotals, divRoundHalfUp, formatInvoiceNumber, formatTaxRate, parseTaxPercent } from "../app/services/documents/invoice-math";
import { maskDigits } from "../app/services/documents/statement-share.server";
import { pdfText, renderInvoicePdf, renderStatementPdf } from "../app/services/documents/pdf";

test("totals round half up per line in minor units", () => {
  assert.equal(divRoundHalfUp(5n, 2n), 3n);
  assert.equal(divRoundHalfUp(4n, 2n), 2n);
  // 3 x Rs 1.05 = 315, 18% = 56.7 -> 57
  assert.deepEqual(computeLine({ description: "x", quantity: 3, unitPriceMinor: 105n, discountMinor: 0n, taxRateBp: 1800 }), { netMinor: 315n, taxMinor: 57n });
  // exact half: net 25 at 10% = 2.5 -> 3
  assert.equal(computeLine({ description: "x", quantity: 1, unitPriceMinor: 25n, discountMinor: 0n, taxRateBp: 1000 }).taxMinor, 3n);
  // net 24 at 10% = 2.4 -> 2; discount applies before tax
  assert.equal(computeLine({ description: "x", quantity: 1, unitPriceMinor: 30n, discountMinor: 6n, taxRateBp: 1000 }).taxMinor, 2n);
  // each line rounds on its own: two lines of 25 at 10% give 3 + 3, not round(5.0)
  const totals = computeTotals([
    { description: "a", quantity: 1, unitPriceMinor: 25n, discountMinor: 0n, taxRateBp: 1000 },
    { description: "b", quantity: 1, unitPriceMinor: 25n, discountMinor: 0n, taxRateBp: 1000 },
  ]);
  assert.deepEqual([totals.subtotalMinor, totals.taxMinor, totals.totalMinor], [50n, 6n, 56n]);
});

test("invalid lines are rejected", () => {
  const base = { description: "x", quantity: 1, unitPriceMinor: 100n, discountMinor: 0n, taxRateBp: 0 };
  assert.throws(() => computeLine({ ...base, quantity: 0 }), /Quantity/);
  assert.throws(() => computeLine({ ...base, quantity: 1.5 }), /Quantity/);
  assert.throws(() => computeLine({ ...base, discountMinor: 101n }), /discount/);
  assert.throws(() => computeLine({ ...base, taxRateBp: 10_001 }), /Tax rate/);
  assert.throws(() => computeTotals([]), /at least one/);
});

test("number format and tax percent parsing", () => {
  assert.equal(formatInvoiceNumber(2026, 1), "INV-2026-0001");
  assert.equal(formatInvoiceNumber(2026, 12345), "INV-2026-12345");
  assert.equal(parseTaxPercent("18"), 1800);
  assert.equal(parseTaxPercent("12.5%"), 1250);
  assert.equal(parseTaxPercent(""), 0);
  assert.throws(() => parseTaxPercent("abc"));
  assert.equal(formatTaxRate(1250), "12.5%");
  assert.equal(formatTaxRate(1800), "18%");
});

test("PDF output starts with %PDF- and is English only", async () => {
  assert.equal(pdfText("Ali علی"), "Ali ???");
  const statement = await renderStatementPdf({
    merchant: "Demo", partyName: "Ali Traders", from: "2026-01-01", to: "2026-12-01", openingMinor: 0n, closingMinor: 1_000_00n, generatedAt: new Date("2026-12-01T09:00:00Z"),
    rows: Array.from({ length: 80 }, (_, i) => ({ date: "2026-11-10", details: `Row ${i} ${"long text ".repeat(12)}`, direction: "GAVE" as const, amountMinor: 100n, runningMinor: BigInt(i * 100) })),
  });
  assert.equal(Buffer.from(statement.slice(0, 5)).toString("latin1"), "%PDF-");
  const invoice = await renderInvoicePdf({
    merchant: "Demo", status: "ISSUED", year: 2026, sequence: 1, issueDate: "2026-12-01", dueOn: null, partyName: "Ali", fbrInvoiceNumber: "FBR-1",
    notes: "Thanks", voidReason: "", lines: [{ description: "Widget", quantity: 2, unitPriceMinor: 1000n, discountMinor: 0n, taxRateBp: 1800, netMinor: 2000n, taxMinor: 360n }],
    subtotalMinor: 2000n, taxMinor: 360n, totalMinor: 2360n, generatedAt: new Date(),
  });
  assert.equal(Buffer.from(invoice.slice(0, 5)).toString("latin1"), "%PDF-");
});

test("shared statement text hides phone-like digit runs", () => {
  assert.equal(maskDigits("Call 0300 1234567 about INV-2026-0001"), "Call [hidden] about INV-2026-0001");
  assert.equal(maskDigits("Order #1042"), "Order #1042");
});
