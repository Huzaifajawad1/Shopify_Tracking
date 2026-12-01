import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv } from "../app/services/csv";
import {
  BANK_HEADERS,
  REMITTANCE_HEADERS,
  parseBankCreditCsv,
  parseRemittanceCsv,
  safeCsv,
  suggestExactMatches,
  summarizeFinanceClose,
  verifyAllocation,
} from "../app/services/finance";
import type { AllocationSide } from "../app/services/finance";

const remittanceHead = REMITTANCE_HEADERS.join(",");
const bankHead = BANK_HEADERS.join(",");
const statement = "batch-1,2026-11-20,transfer-1,PKR,row-1,CN-1,125000,9000,1000,2500,2500,1300,0,108700";

function bankCsv(...rows: string[]) {
  return [bankHead, ...rows].join("\r\n");
}

test("CSV uses exact template columns and supports quoting, CRLF, and BOM", () => {
  assert.deepEqual(parseCsv('\uFEFFheader,other\r\n"quote ""in"" cell","line\r\nbreak"\r\n', ["header", "other"]), [
    ['quote "in" cell', "line\r\nbreak"],
  ]);
  assert.throws(() => parseCsv("b,a\n1,2", ["a", "b"]), /column names and order/);
  assert.throws(() => parseCsv('a,b\n"part"end,2', ["a", "b"]), /Invalid quoting/);
  assert.throws(() => parseCsv('a\n"unclosed', ["a"]), /unclosed quoted/);
  assert.throws(() => parseCsv("a,b\n1", ["a", "b"]), /wrong number/);
  assert.throws(() => parseCsv(`a\n${"1\n".repeat(2001)}`, ["a"]), /at most 2000/);
});

test("remittance reconciliation validates totals and preserves signed adjustments", () => {
  const adjustment = "batch-1,2026-11-20,transfer-1,PKR,row-2,CN-1,0,0,0,0,0,0,-700,-700";
  const [batch] = parseRemittanceCsv([remittanceHead, statement, adjustment].join("\n"));
  assert.equal(batch.netMinor, 108000n);
  assert.equal(batch.rows[0].incomeWithholdingMinor, 2500n);
  assert.equal(batch.rows[1].sourceLine, 3);
  assert.equal(batch.rows[1].adjustmentMinor, -700n);
  assert.throws(() => parseRemittanceCsv(`${remittanceHead}\n${statement.replace(/108700$/, "108701")}`), /must equal/);
  assert.throws(() => parseRemittanceCsv(`${remittanceHead}\n${statement}\n${statement}`), /row_reference.*unique/);
  assert.throws(() => parseRemittanceCsv([remittanceHead, statement, adjustment.replace("PKR", "USD")].join("\n")), /conflicting payout/);
});

test("bank import rejects ambiguous files, impossible dates and non-integer credits", () => {
  const credits = parseBankCreditCsv(bankCsv('"credit,1",2024-02-29,,PKR,900000000000000'));
  assert.equal(credits[0].creditReference, "credit,1");
  assert.equal(credits[0].payoutReference, null);
  assert.equal(credits[0].amountMinor, 900000000000000n);
  assert.throws(() => parseBankCreditCsv(bankCsv("a,2025-02-29,,PKR,500")), /valid date/);
  assert.throws(() => parseBankCreditCsv(bankCsv("a,2026-11-20,,PKR,1.50")), /integer amount/);
  assert.throws(() => parseBankCreditCsv(bankCsv("a,2026-11-20,,PKR,-1")), /integer amount/);
  assert.throws(() => parseBankCreditCsv(bankCsv("a,2026-11-20,,pkr,500")), /uppercase currency/);
  assert.throws(() => parseBankCreditCsv(bankCsv("a,2026-11-20,,PKR,50", "a,2026-11-20,,PKR,50")), /credit_reference.*unique/);
});

const batch: AllocationSide = { id: "remittance", currency: "PKR", payoutReference: "exact-ref", totalMinor: 500n, allocatedMinor: 0n, date: new Date("2026-11-20") };
const bank: AllocationSide = { ...batch, id: "credit", date: new Date("2026-11-21") };

test("match suggestions require unique reference, currency, untouched amount and plausible chronology", () => {
  assert.deepEqual(suggestExactMatches([batch], [bank]), [{ remittanceId: batch.id, bankCreditId: bank.id, amountMinor: 500n }]);
  assert.deepEqual(suggestExactMatches([batch], [bank, { ...bank, id: "second", totalMinor: 150n }]), []);
  assert.deepEqual(suggestExactMatches([batch, { ...batch, id: "second" }], [bank]), []);
  assert.deepEqual(suggestExactMatches([batch], [{ ...bank, currency: "USD" }]), []);
  assert.deepEqual(suggestExactMatches([batch], [{ ...bank, payoutReference: null }]), []);
  assert.deepEqual(suggestExactMatches([batch], [{ ...bank, date: new Date("2026-11-19") }]), []);
  assert.deepEqual(suggestExactMatches([batch], [{ ...bank, allocatedMinor: 1n }]), []);
});

test("reviewed allocations account for both sides of partial and batched credits", () => {
  const partiallyAllocatedBatch = { ...batch, allocatedMinor: 300n };
  const partiallyAllocatedBank = { ...bank, totalMinor: 250n, allocatedMinor: 100n };
  assert.doesNotThrow(() => verifyAllocation(partiallyAllocatedBatch, partiallyAllocatedBank, 150n));
  assert.throws(() => verifyAllocation(partiallyAllocatedBatch, partiallyAllocatedBank, 151n), /remaining balances/);
  assert.throws(() => verifyAllocation(partiallyAllocatedBatch, { ...bank, totalMinor: 1_000n }, 201n), /remaining balances/);
  assert.throws(() => verifyAllocation(batch, { ...bank, currency: "USD" }, 100n), /currencies must match/);
  assert.throws(() => verifyAllocation(batch, bank, 0n), /positive/);
});

test("CSV export neutralizes formula references and preserves signed numeric amounts", () => {
  const reference = ' =HYPERLINK("example", "open")';
  const exportData = safeCsv([["reference", "description", "amount"], [reference, "Row, okay", -42n]]);
  assert.deepEqual(parseCsv(exportData, ["reference", "description", "amount"]), [[`'${reference}`, "Row, okay", "-42"]]);
});

test("period close separates declared net, adjustments and bank allocations", () => {
  const entries = parseRemittanceCsv([
    remittanceHead, statement, "batch-2,2026-11-21,transfer-2,PKR,row-2,CN-2,0,0,0,0,0,0,-700,-700",
  ].join("\n")).flatMap((source) => source.rows);
  assert.deepEqual(summarizeFinanceClose(entries, [
    { netMinor: 108700n, allocatedMinor: 100000n }, { netMinor: -700n, allocatedMinor: 0n },
  ], [{ amountMinor: 120000n, allocatedMinor: 100000n }], 2), {
    collectedMinor: "125000", deductionsMinor: "16300", adjustmentMinor: "-700", declaredNetMinor: "108000",
    bankVerifiedMinor: "100000", openToVerifyMinor: "8700", bankCreditsMinor: "120000", unallocatedCreditsMinor: "20000", openDisputes: 2,
  });
});
