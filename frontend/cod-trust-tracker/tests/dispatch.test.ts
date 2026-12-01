import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCsv, genericColumns, localPhone, parseColumnSpec, rupees, validateColumns, CsvTemplateError, usesPersonalData,
} from "../app/services/dispatch/csv-templates";
import {
  classifyScan, formatLoadsheetNumber, loadsheetTotals, normalizeScan, orderNamesForScan, type ScanCandidate,
} from "../app/services/dispatch/scan";

const shipment = (id: string, over: Partial<ScanCandidate & { matchedBy: "tracking" | "order" }> = {}): ScanCandidate & { matchedBy: "tracking" | "order" } => ({
  id, accountId: "acc1", trackingNumber: `CN${id}`, status: "BOOKED", orderName: `#${id}`,
  orderReady: true, orderCancelled: false, matchedBy: "tracking", ...over,
});
const context = (over: Partial<Parameters<typeof classifyScan>[2]> = {}) => ({
  accountId: "acc1", onThisSheet: new Set<string>(), onOtherSheet: new Map<string, string>(), ...over,
});

test("scan classification covers every feedback state", () => {
  assert.equal(classifyScan("", [], context()).state, "empty");
  assert.equal(classifyScan("X", [], context()).state, "not_found");
  assert.equal(classifyScan("CN1", [shipment("1")], context()).state, "added");
  assert.equal(classifyScan("CN1", [shipment("1")], context({ onThisSheet: new Set(["1"]) })).state, "already_scanned");
  assert.equal(classifyScan("CN1", [shipment("1", { accountId: "acc2" })], context()).state, "wrong_account");
  assert.equal(classifyScan("CN1", [shipment("1", { status: "VOIDED" })], context()).state, "voided");
  assert.equal(classifyScan("CN1", [shipment("1", { orderCancelled: true })], context()).state, "voided");
  assert.equal(classifyScan("CN1", [shipment("1", { status: "DISPATCHED" })], context()).state, "already_dispatched");
  assert.equal(classifyScan("CN1", [shipment("1", { status: "IN_TRANSIT" })], context()).state, "already_dispatched");
  assert.equal(classifyScan("CN1", [shipment("1", { orderReady: false })], context()).state, "not_ready");
  const other = classifyScan("CN1", [shipment("1")], context({ onOtherSheet: new Map([["1", "LS-000007"]]) }));
  assert.equal(other.state, "on_other_loadsheet");
  assert.match(other.message, /LS-000007/);
});

test("a tracking match wins over order-name matches and other accounts are never added", () => {
  const byTracking = shipment("1");
  const byOrder = shipment("2", { matchedBy: "order" });
  assert.equal(classifyScan("CN1", [byOrder, byTracking], context()).shipment?.id, "1");
  const result = classifyScan("#2", [shipment("2", { matchedBy: "order", accountId: "acc2" })], context());
  assert.equal(result.state, "wrong_account");
});

test("order-name scans with several bookable shipments are ambiguous", () => {
  const a = shipment("1", { matchedBy: "order", orderName: "#9" });
  const b = shipment("2", { matchedBy: "order", orderName: "#9" });
  assert.equal(classifyScan("#9", [a, b], context()).state, "ambiguous");
  const done = shipment("2", { matchedBy: "order", orderName: "#9", status: "VOIDED" });
  const picked = classifyScan("#9", [a, done], context());
  assert.equal(picked.state, "added");
  assert.equal(picked.shipment?.id, "1");
});

test("scan input is normalised", () => {
  assert.equal(normalizeScan("  cn123\r\n"), "cn123");
  assert.equal(normalizeScan("a\u0000b\u001bc"), "abc");
  assert.equal(normalizeScan("x".repeat(100)).length, 64);
  assert.deepEqual(orderNamesForScan("#1001"), ["1001", "#1001"]);
  assert.deepEqual(orderNamesForScan("1001"), ["1001", "#1001"]);
  assert.deepEqual(orderNamesForScan("#"), []);
});

test("loadsheet numbers and totals", () => {
  assert.equal(formatLoadsheetNumber(123), "LS-000123");
  assert.equal(formatLoadsheetNumber(1234567), "LS-1234567");
  assert.throws(() => formatLoadsheetNumber(0));
  const totals = loadsheetTotals([{ codMinor: 125099n, pieces: 2 }, { codMinor: 0n, pieces: 1 }]);
  assert.deepEqual(totals, { count: 2, pieces: 3, codMinor: 125099n });
});

test("rupees and phones format for courier uploads", () => {
  assert.equal(rupees(125099n), "1250.99");
  assert.equal(rupees(5n), "0.05");
  assert.equal(rupees(0n), "0.00");
  assert.equal(localPhone("+92 300-1234567"), "03001234567");
  assert.equal(localPhone("92300 1234567"), "03001234567");
  assert.equal(localPhone("0300 1234567"), "03001234567");
});

test("template columns are checked against the field allowlist", () => {
  assert.deepEqual(parseColumnSpec("Name = consigneeName\nCOD = codAmountRupees"), [
    { header: "Name", field: "consigneeName" }, { header: "COD", field: "codAmountRupees" },
  ]);
  assert.throws(() => parseColumnSpec("Name = password"), CsvTemplateError);
  assert.throws(() => parseColumnSpec("no separator"), CsvTemplateError);
  assert.throws(() => parseColumnSpec(""), CsvTemplateError);
  assert.throws(() => validateColumns([{ header: "", field: "city" }]), CsvTemplateError);
  assert.throws(() => validateColumns(Array.from({ length: 31 }, () => ({ header: "h", field: "city" }))), CsvTemplateError);
  assert.equal(usesPersonalData([{ header: "Order", field: "orderName" }]), false);
  assert.equal(usesPersonalData(genericColumns), true);
});

test("CSV export neutralises formulas and keeps column order", () => {
  const row = {
    orderName: "#1001", consigneeName: "=HYPERLINK(\"x\")", consigneePhone: "03001234567", address: "House 1, \"Main\" St",
    city: "Karachi", codAmountRupees: "1250.99", pieces: "1", weightKg: "", productDescription: "@cmd", specialInstructions: "-1+1",
  };
  const csv = buildCsv([{ header: "City", field: "city" }, { header: "Who", field: "consigneeName" }, { header: "Addr", field: "address" }, { header: "P", field: "productDescription" }, { header: "S", field: "specialInstructions" }], [row]);
  assert.equal(csv, `"City","Who","Addr","P","S"\r\n"Karachi","'=HYPERLINK(""x"")","House 1, ""Main"" St","'@cmd","'-1+1"\r\n`);
});
