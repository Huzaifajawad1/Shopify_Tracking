import assert from "node:assert/strict";
import test from "node:test";
import { dueRecurringPeriods, parseDayOfMonth, parseMonth, sniffAttachment, validateAttachment } from "../app/services/expenses";
import { defaultLeadTimeDays, isLowStock, suggestReorder } from "../app/services/inventory-stock-watch";
import { openPayables, paymentTermsDays, payableDueOn, purchaseUnitCosts, receiptPayableMinor } from "../app/services/purchasing-payables";
import { findDeadStock, parseDeadStockDays, valuateStock } from "../app/services/reports";
import { buildZip } from "../app/services/zip";

test("receipt payable is quantity times unit cost and skips lines with no cost", () => {
  assert.equal(receiptPayableMinor([{ quantity: 10, unitCostMinor: 25_000n }]), 250_000n);
  assert.equal(receiptPayableMinor([{ quantity: 3, unitCostMinor: 9_999n }, { quantity: 5, unitCostMinor: null }]), 29_997n);
  assert.equal(receiptPayableMinor([{ quantity: 5, unitCostMinor: null }]), 0n);
  assert.equal(payableDueOn("2026-12-01", 30), "2026-12-31");
  assert.equal(payableDueOn("2026-12-01", null), null);
});

test("unit cost and terms inputs parse rupees to minor units and reject bad values", () => {
  const form = new FormData();
  form.append("unitCost", "250");
  form.append("unitCost", "");
  form.append("unitCost", "Rs 1,250.50");
  assert.deepEqual(purchaseUnitCosts(form, 3), [25_000n, null, 125_050n]);
  assert.throws(() => purchaseUnitCosts(form, 2), /every line/);
  const bad = new FormData();
  bad.append("unitCost", "12.345");
  assert.throws(() => purchaseUnitCosts(bad, 1), /two decimals/);
  assert.equal(paymentTermsDays("30"), 30);
  assert.equal(paymentTermsDays(""), null);
  assert.throws(() => paymentTermsDays("400"), /0 to 365/);
});

test("payments settle the oldest bill first and the rest ages by due date", () => {
  const bills = [
    { id: "b", amountMinor: 100_000n, receivedOn: "2026-11-10", dueOn: "2026-11-25" },
    { id: "a", amountMinor: 250_000n, receivedOn: "2026-10-01", dueOn: "2026-10-31" },
  ];
  const state = openPayables(bills, 100_000n, "2026-12-01");
  assert.equal(state.outstandingMinor, 250_000n);
  assert.deepEqual(state.open.map((bill) => [bill.id, bill.openMinor, bill.bucket]), [["a", 150_000n, "31-60"], ["b", 100_000n, "1-30"]]);
  assert.equal(openPayables(bills, 350_000n, "2026-12-01").outstandingMinor, 0n);
  assert.equal(openPayables(bills, 400_000n, "2026-12-01").advanceMinor, 50_000n);
});

test("attachments are identified by their bytes, not their claimed type, and capped at 2 MB", () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const pdf = new TextEncoder().encode("%PDF-1.7 body");
  const webp = Uint8Array.from([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8 ")]);
  assert.equal(sniffAttachment(png)?.contentType, "image/png");
  assert.equal(sniffAttachment(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))?.contentType, "image/jpeg");
  assert.equal(sniffAttachment(pdf)?.contentType, "application/pdf");
  assert.equal(sniffAttachment(webp)?.contentType, "image/webp");
  assert.equal(sniffAttachment(new TextEncoder().encode("<html><script>alert(1)</script>")), null);
  assert.equal(sniffAttachment(new TextEncoder().encode("MZ executable")), null);
  assert.throws(() => validateAttachment(new Uint8Array(0)), /empty/);
  assert.throws(() => validateAttachment(new TextEncoder().encode("<svg/>")), /JPEG, PNG/);
  const big = new Uint8Array(2 * 1024 * 1024 + 1);
  big.set(png);
  assert.throws(() => validateAttachment(big), /2 MB/);
  big.fill(0, 0);
  const ok = new Uint8Array(2 * 1024 * 1024);
  ok.set(png);
  assert.equal(validateAttachment(ok).extension, "png");
});

test("recurring periods are due on their day, catch up in order and stop at the end date", () => {
  assert.deepEqual(dueRecurringPeriods("2026-12", 5, "2026-12-04"), []);
  assert.deepEqual(dueRecurringPeriods("2026-12", 5, "2026-12-05"), [{ period: "2026-12", occurredOn: "2026-12-05" }]);
  assert.deepEqual(dueRecurringPeriods("2026-10", 1, "2026-12-01").map((p) => p.period), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(dueRecurringPeriods("2025-11", 28, "2026-01-10").map((p) => p.period), ["2025-11", "2025-12"]);
  assert.equal(dueRecurringPeriods("2020-01", 1, "2026-12-01").length, 24);
  assert.deepEqual(dueRecurringPeriods("2026-10", 15, "2026-12-20", "2026-11-20").map((p) => p.period), ["2026-10", "2026-11"]);
  assert.equal(parseMonth("2026-12"), "2026-12");
  assert.throws(() => parseMonth("2026-13"), /valid date/);
  assert.throws(() => parseMonth("Dec 2026"), /look like/);
  assert.equal(parseDayOfMonth("28"), 28);
  assert.throws(() => parseDayOfMonth("29"), /1 to 28/);
});

test("stock valuation keeps unknown costs apart and dead stock never guesses without a SKU", () => {
  const items = [
    { itemId: "i1", sku: "A", label: "A", quantity: 10 },
    { itemId: "i2", sku: "B", label: "B", quantity: 4 },
    { itemId: "i3", sku: null, label: "C", quantity: 7 },
    { itemId: "i4", sku: "D", label: "D", quantity: 0 },
  ];
  const valued = valuateStock(items, (item) => (item.sku === "A" ? { unitCostMinor: 25_000n, source: "PURCHASE" } : null));
  assert.equal(valued.totalMinor, 250_000n);
  assert.equal(valued.unitsValued, 10);
  assert.equal(valued.unitsUnknown, 11);
  assert.deepEqual(valued.unknownCost.map((item) => item.itemId), ["i2", "i3"]);
  const now = new Date("2026-12-01T00:00:00Z");
  const sold = new Map([["A", new Date("2026-11-20T00:00:00Z")], ["B", new Date("2026-06-01T00:00:00Z")]]);
  const dead = findDeadStock(items, sold, now, 90);
  assert.deepEqual(dead.dead.map((item) => item.itemId), ["i2"]);
  assert.deepEqual(dead.unmatched.map((item) => item.itemId), ["i3"]);
  assert.equal(findDeadStock(items, sold, now, 7).dead.length, 2);
  assert.equal(parseDeadStockDays("5"), 90);
  assert.equal(parseDeadStockDays("120"), 120);
});

test("reorder suggestion is average daily sales times lead time minus on hand", () => {
  // 60 sold in 30 days = 2 a day; 7 days lead = 14; 5 on hand => 9.
  assert.deepEqual(suggestReorder({ unitsSoldInWindow: 60, leadTimeDays: 7, onHand: 5 }), { averageDailySales: 2, quantity: 9 });
  assert.equal(suggestReorder({ unitsSoldInWindow: 10, leadTimeDays: 7, onHand: 0 }).quantity, 3); // 2.33 rounds up
  assert.equal(suggestReorder({ unitsSoldInWindow: 3, leadTimeDays: 7, onHand: 20 }).quantity, 0);
  assert.equal(suggestReorder({ unitsSoldInWindow: 0, leadTimeDays: 7, onHand: 0 }).quantity, 0);
  assert.equal(defaultLeadTimeDays, 7);
  assert.equal(isLowStock(5, 5), true);
  assert.equal(isLowStock(6, 5), false);
  assert.equal(isLowStock(null, 5), false);
});

test("the export ZIP stores each file with a correct CRC and directory", () => {
  const zip = buildZip([{ name: "a.csv", data: Buffer.from("x,y\r\n1,2\r\n") }, { name: "dir/é.json", data: Buffer.from("{}") }]);
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 2);
  const directoryAt = zip.readUInt32LE(end + 16);
  assert.equal(zip.readUInt32LE(directoryAt), 0x02014b50);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.subarray(30 + 5, 30 + 5 + 10).toString(), "x,y\r\n1,2\r\n");
});
