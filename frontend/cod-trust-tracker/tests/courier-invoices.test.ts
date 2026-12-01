import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CourierInvoiceError, agingBucket, assertPaymentAllowed, classifyLines, computeNet, findNotInvoiced, invoiceFingerprint,
  parseInvoiceCsv, parseRupeesToMinor, paymentDerivedStatus, reconcileHeader,
} from "../app/services/courier-invoices";
import type { InvoiceHeader, ShipmentRef } from "../app/services/courier-invoices";

test("rupees convert exactly to minor units without floats", () => {
  assert.equal(parseRupeesToMinor("1250.99"), 125099n);
  assert.equal(parseRupeesToMinor("1,250.9"), 125090n);
  assert.equal(parseRupeesToMinor("Rs. 10"), 1000n);
  assert.equal(parseRupeesToMinor("0.07"), 7n);
  assert.equal(parseRupeesToMinor("19.10"), 1910n);
  assert.equal(parseRupeesToMinor("100.500"), 10050n);
  assert.equal(parseRupeesToMinor("-5.25", "x", true), -525n);
  assert.throws(() => parseRupeesToMinor("1.234"), /2 decimal/);
  assert.throws(() => parseRupeesToMinor("-1"), /negative/);
  assert.throws(() => parseRupeesToMinor("abc"), CourierInvoiceError);
  assert.throws(() => parseRupeesToMinor(""), /empty/);
});

test("CSV parsing maps flexible headers and optional columns", () => {
  const lines = parseInvoiceCsv("﻿CN,COD Amount,Fee,GST\nA1,\"1,500.00\",150,24.50\nA2,200.5,0,0\n");
  assert.deepEqual(lines[0], { sourceLine: 2, trackingNumber: "A1", codMinor: 150000n, deliveryChargeMinor: 15000n, returnChargeMinor: 0n, taxMinor: 2450n });
  assert.equal(lines[1].codMinor, 20050n);
  const minimal = parseInvoiceCsv("consignment_no,cod\nZ9,10\n");
  assert.equal(minimal[0].taxMinor, 0n);
});

test("CSV parsing rejects ambiguous or bad input", () => {
  assert.throws(() => parseInvoiceCsv("cod\n10\n"), /tracking column/);
  assert.throws(() => parseInvoiceCsv("cn\nA\n"), /COD column/);
  assert.throws(() => parseInvoiceCsv("cn,tracking,cod\nA,B,1\n"), /more than one tracking/);
  assert.throws(() => parseInvoiceCsv("cn,cod\nA,1\nA,2\n"), /appears twice/);
  assert.throws(() => parseInvoiceCsv("cn,cod\nA,1.999\n"), /CSV record 2.*2 decimal/);
  assert.throws(() => parseInvoiceCsv("cn,cod\nA\n"), /wrong number/);
  assert.throws(() => parseInvoiceCsv("cn,cod\n"), /at least one/);
});

const header: InvoiceHeader = {
  grossCodMinor: 170000n, deliveryChargesMinor: 15000n, returnChargesMinor: 0n, taxMinor: 2450n, otherDeductionsMinor: 500n, netPayableMinor: 152050n,
};
const lines = parseInvoiceCsv("cn,cod,fee,gst\nA1,1500,150,24.50\nA2,200,0,0\n");

test("header must reconcile to the lines exactly", () => {
  assert.equal(computeNet(header), 152050n);
  const ok = reconcileHeader(header, lines);
  assert.equal(ok.balanced, true);
  assert.equal(ok.differenceMinor, 0n);
  const off = reconcileHeader({ ...header, grossCodMinor: 170100n, netPayableMinor: 152150n }, lines);
  assert.equal(off.balanced, false);
  assert.equal(off.differences.gross, 100n);
  assert.equal(off.differenceMinor, 100n);
  const badNet = reconcileHeader({ ...header, netPayableMinor: 152049n }, lines);
  assert.equal(badNet.balanced, false);
  assert.equal(badNet.differences.net, -1n);
});

test("matching flags unmatched, mismatched and duplicate lines and lists uninvoiced shipments", () => {
  const shipments = new Map<string, ShipmentRef>([
    ["A1", { id: "s1", codMinor: 150000n, currency: "PKR", orderName: "#1" }],
    ["A2", { id: "s2", codMinor: 25000n, currency: "PKR", orderName: "#2" }],
  ]);
  const three = parseInvoiceCsv("cn,cod\nA1,1500\nA2,200\nA3,10\n");
  const out = classifyLines(three, shipments, new Map(), "PKR");
  assert.deepEqual(out.map((line) => line.lineStatus), ["MATCHED", "AMOUNT_MISMATCH", "UNMATCHED"]);
  assert.equal(out[0].shipmentId, "s1");
  assert.equal(out[2].shipmentId, null);
  const dup = classifyLines(three, shipments, new Map([["A1", "INV-1"]]), "PKR");
  assert.equal(dup[0].lineStatus, "DUPLICATE_ACROSS_INVOICES");
  assert.match(dup[0].note ?? "", /INV-1/);
  const currencyClash = classifyLines(three, shipments, new Map(), "USD");
  assert.equal(currencyClash[0].lineStatus, "AMOUNT_MISMATCH");
  const missing = findNotInvoiced([{ trackingNumber: "A1" }, { trackingNumber: "B7" }], new Set(["A1"]));
  assert.deepEqual(missing, [{ trackingNumber: "B7" }]);
});

test("payment status moves POSTED to PARTIALLY_PAID to PAID and rejects overpayment", () => {
  assert.equal(paymentDerivedStatus(1000n, 0n, false), "POSTED");
  assert.equal(paymentDerivedStatus(1000n, 400n, false), "PARTIALLY_PAID");
  assert.equal(paymentDerivedStatus(1000n, 1000n, false), "PAID");
  assert.equal(paymentDerivedStatus(1000n, 1000n, true), "DISPUTED");
  assert.doesNotThrow(() => assertPaymentAllowed("POSTED", 1000n, 0n, 1000n));
  assert.throws(() => assertPaymentAllowed("PARTIALLY_PAID", 1000n, 400n, 601n), /overpay/);
  assert.throws(() => assertPaymentAllowed("POSTED", 1000n, 0n, 0n), /greater than zero/);
  assert.throws(() => assertPaymentAllowed("DRAFT", 1000n, 0n, 1n), /Post the invoice/);
});

test("aging buckets and fingerprints are stable", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const at = (days: number) => new Date(now.getTime() - days * 86_400_000);
  assert.deepEqual([0, 15, 16, 30, 31, 60, 61].map((days) => agingBucket(at(days), now)), ["0-15", "0-15", "16-30", "16-30", "31-60", "31-60", "60+"]);
  const reversed = [...lines].reverse();
  assert.equal(invoiceFingerprint("a", "I1", "PKR", "2026-11-01", "2026-11-15", header, lines), invoiceFingerprint("a", "I1", "PKR", "2026-11-01", "2026-11-15", header, reversed));
  assert.notEqual(invoiceFingerprint("a", "I1", "PKR", "2026-11-01", "2026-11-15", header, lines), invoiceFingerprint("a", "I2", "PKR", "2026-11-01", "2026-11-15", header, lines));
});
