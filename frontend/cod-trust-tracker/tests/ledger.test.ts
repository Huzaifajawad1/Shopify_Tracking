import assert from "node:assert/strict";
import test from "node:test";
import {
  LedgerInputError, ageEntries, balanceLabel, balanceMinor, bucketFor, buildReminderMessage, buildStatement, cashDirectionFor,
  daysBetween, describeBalance, formatMinor, formatRupees, parseDay, parseRupees, reminderAllowed, reversalOf, totalsFromNets, waLink,
} from "../app/services/ledger/ledger";
import type { EntryLike } from "../app/services/ledger/ledger";
import { dailyCashbook, monthlyCashTotals, cashPosition } from "../app/services/ledger/cashbook";
import type { CashLike } from "../app/services/ledger/cashbook";

let seq = 0;
const entry = (direction: "GAVE" | "GOT", rupees: number, occurredOn: string, dueOn: string | null = null, extra: Partial<EntryLike> = {}): EntryLike => ({
  id: `e${String(++seq).padStart(3, "0")}`, direction, amountMinor: BigInt(rupees) * 100n, occurredOn, dueOn, reversesEntryId: null, ...extra,
});

test("rupee input parses exactly without floats and rejects ambiguous input", () => {
  assert.equal(parseRupees("12500"), 1_250_000n);
  assert.equal(parseRupees("12,500"), 1_250_000n);
  assert.equal(parseRupees("Rs 1,250.5"), 125_050n);
  assert.equal(parseRupees("PKR 1250.99"), 125_099n);
  assert.equal(parseRupees("0.10"), 10n);
  assert.equal(parseRupees("0.29"), 29n); // 0.29 * 100 is 28.999... in floating point
  assert.equal(parseRupees("1234567.89"), 123_456_789n);
  for (const bad of ["", "0", "0.00", "-5", "1.234", "1,25,000", "12,50", "1e3", "abc", "1 000", ".5", "5.", "99999999999999"]) {
    assert.throws(() => parseRupees(bad), LedgerInputError, bad);
  }
  assert.throws(() => parseRupees(null), LedgerInputError);
});

test("minor units format back with grouping and optional paisa", () => {
  assert.equal(formatMinor(1_250_000n), "12,500");
  assert.equal(formatMinor(125_099n), "1,250.99");
  assert.equal(formatMinor(5n), "0.05");
  assert.equal(formatMinor(-125_050n), "-1,250.50");
  assert.equal(formatRupees(0n), "Rs 0");
  assert.equal(parseRupees(formatMinor(987_654_321n)), 987_654_321n);
});

test("dates are validated as real calendar days", () => {
  assert.equal(parseDay("2026-02-28"), "2026-02-28");
  for (const bad of ["2026-02-30", "2026-13-01", "26-01-01", "", "1999-12-31", "2026-1-1"]) assert.throws(() => parseDay(bad), LedgerInputError, bad);
  assert.equal(daysBetween("2026-11-30", "2026-12-01"), 1);
  assert.equal(daysBetween("2026-12-01", "2026-11-01"), -30);
});

test("sign convention: GAVE minus GOT, positive means you will get", () => {
  // Customer: credit sale 10,000 (GAVE), payment received 4,000 (GOT) -> customer owes 6,000.
  const customer = [entry("GAVE", 10_000, "2026-11-01"), entry("GOT", 4_000, "2026-11-10")];
  assert.equal(balanceMinor(customer), 600_000n);
  assert.deepEqual(describeBalance(600_000n), { side: "GET", amountMinor: 600_000n });
  assert.equal(balanceLabel(600_000n), "You will get Rs 6,000");
  // Supplier: bill received 50,000 (GOT), payment made 20,000 (GAVE) -> merchant owes 30,000.
  const supplier = [entry("GOT", 50_000, "2026-11-01"), entry("GAVE", 20_000, "2026-11-05")];
  assert.equal(balanceMinor(supplier), -3_000_000n);
  assert.equal(balanceLabel(-3_000_000n), "You will give Rs 30,000");
  // Overpaying a supplier flips to receivable.
  assert.equal(describeBalance(balanceMinor([...supplier, entry("GAVE", 40_000, "2026-11-06")])).side, "GET");
  assert.equal(balanceLabel(0n), "Settled");
  assert.deepEqual(totalsFromNets([600_000n, -3_000_000n, 0n, 100n]), { youWillGet: 600_100n, youWillGive: 3_000_000n });
});

test("which party entries move cash", () => {
  assert.equal(cashDirectionFor("CUSTOMER", "GOT"), "IN");
  assert.equal(cashDirectionFor("CUSTOMER", "GAVE"), null);
  assert.equal(cashDirectionFor("SUPPLIER", "GAVE"), "OUT");
  assert.equal(cashDirectionFor("SUPPLIER", "GOT"), null);
  assert.equal(cashDirectionFor("COURIER", "GOT"), "IN");
  assert.equal(cashDirectionFor("OTHER", "GAVE"), "OUT");
});

test("a reversal is the opposite entry and nets the balance to zero; reversals cannot be reversed", () => {
  const original = { id: "x1", direction: "GAVE" as const, amountMinor: 123_456n, sourceType: "MANUAL" };
  const undo = reversalOf(original);
  assert.deepEqual(undo, { direction: "GOT", amountMinor: 123_456n, reversesEntryId: "x1" });
  assert.equal(balanceMinor([original, undo]), 0n);
  assert.throws(() => reversalOf({ ...original, sourceType: "REVERSAL" }), /cannot be reversed/);
});

test("ageing allocates payments FIFO and buckets by days overdue", () => {
  const asOf = "2026-12-01";
  const entries = [
    entry("GAVE", 1_000, "2026-07-01", "2026-07-15"), // 139 days overdue
    entry("GAVE", 2_000, "2026-09-01", "2026-09-15"), // 77 days
    entry("GAVE", 3_000, "2026-10-01", "2026-10-20"), // 42 days
    entry("GAVE", 4_000, "2026-11-01", "2026-11-25"), // 6 days
    entry("GAVE", 5_000, "2026-11-20", "2026-12-10"), // not yet due
    entry("GOT", 1_500, "2026-11-22"),
  ];
  const result = ageEntries(entries, asOf);
  // 1,500 pays the 1,000 invoice fully and 500 of the 2,000 invoice.
  assert.equal(result.buckets["90+"], 0n);
  assert.equal(result.buckets["61-90"], 150_000n);
  assert.equal(result.buckets["31-60"], 300_000n);
  assert.equal(result.buckets["1-30"], 400_000n);
  assert.equal(result.buckets.current, 500_000n);
  assert.equal(result.outstandingMinor, 1_350_000n);
  assert.equal(result.outstandingMinor, balanceMinor(entries));
  assert.equal(result.openCharges[0].dueOn, "2026-09-15");
  assert.equal(result.unallocatedCreditMinor, 0n);
});

test("ageing: dueOn falls back to the entry date, boundaries, advances and reversals", () => {
  assert.equal(bucketFor(0), "current");
  assert.equal(bucketFor(1), "1-30");
  assert.equal(bucketFor(30), "1-30");
  assert.equal(bucketFor(31), "31-60");
  assert.equal(bucketFor(60), "31-60");
  assert.equal(bucketFor(61), "61-90");
  assert.equal(bucketFor(90), "61-90");
  assert.equal(bucketFor(91), "90+");
  assert.equal(bucketFor(-5), "current");

  const noDue = ageEntries([entry("GAVE", 100, "2026-10-02")], "2026-12-01");
  assert.equal(noDue.buckets["31-60"], 10_000n); // 60 days after the entry date

  const advance = ageEntries([entry("GAVE", 100, "2026-11-01"), entry("GOT", 250, "2026-11-02")], "2026-12-01");
  assert.equal(advance.outstandingMinor, 0n);
  assert.equal(advance.unallocatedCreditMinor, 15_000n);

  // A reversed credit sale and its reversal cancel, so the later payment is not wrongly applied to it.
  const sale = entry("GAVE", 500, "2026-10-01", "2026-10-10");
  const undo = entry("GOT", 500, "2026-10-02", null, { reversesEntryId: sale.id });
  const live = entry("GAVE", 300, "2026-10-05", "2026-10-15");
  const paid = entry("GOT", 100, "2026-10-20");
  const reversed = ageEntries([sale, undo, live, paid], "2026-12-01");
  assert.equal(reversed.outstandingMinor, 20_000n);
  assert.equal(reversed.outstandingMinor, balanceMinor([sale, undo, live, paid]));
  assert.equal(reversed.openCharges.length, 1);

  // Reversing a payment restores the charge.
  const pay = entry("GOT", 300, "2026-10-20");
  const unpay = entry("GAVE", 300, "2026-10-21", null, { reversesEntryId: pay.id });
  assert.equal(ageEntries([live, pay, unpay], "2026-12-01").outstandingMinor, 30_000n);
});

test("payable ageing treats GOT as the charge and GAVE as the payment", () => {
  const bill = entry("GOT", 1_000, "2026-10-01", "2026-11-01");
  const paid = entry("GAVE", 400, "2026-11-15");
  const result = ageEntries([bill, paid], "2026-12-01", "GOT");
  assert.equal(result.outstandingMinor, 60_000n);
  assert.equal(result.buckets["1-30"], 60_000n);
});

test("statement has opening and closing balances and running totals for the range", () => {
  const entries = [
    entry("GAVE", 1_000, "2026-09-30"), entry("GOT", 200, "2026-10-01"), entry("GAVE", 500, "2026-10-15"),
    entry("GOT", 100, "2026-10-31"), entry("GAVE", 900, "2026-11-01"),
  ];
  const statement = buildStatement(entries, "2026-10-01", "2026-10-31");
  assert.equal(statement.openingMinor, 100_000n);
  assert.equal(statement.closingMinor, 120_000n);
  assert.deepEqual(statement.rows.map((row) => row.runningMinor), [80_000n, 130_000n, 120_000n]);
  assert.equal(statement.closingMinor, statement.rows.at(-1)?.runningMinor);
  const empty = buildStatement(entries, "2027-01-01", "2027-01-31");
  assert.equal(empty.openingMinor, empty.closingMinor);
});

test("reminders are limited to one per 24 hours", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  assert.equal(reminderAllowed(null, now), true);
  assert.equal(reminderAllowed(new Date("2026-11-30T12:00:01Z"), now), false);
  assert.equal(reminderAllowed(new Date("2026-11-30T12:00:00Z"), now), true);
});

test("reminder text is bilingual and the wa.me link encodes it", () => {
  const text = buildReminderMessage({ merchant: "demo-shop", partyName: "Ali Traders", amountMinor: 1_250_000n, dueOn: "2026-12-05" });
  assert.match(text, /Assalam o Alaikum Ali Traders, aap ka baqaya Rs 12,500 hai/);
  assert.match(text, /Rs 12,500 is outstanding, due on 2026-12-05/);
  assert.match(text, /- demo-shop$/);
  const link = waLink("923001234567", text);
  assert.ok(link.startsWith("https://wa.me/923001234567?text="));
  assert.ok(!/[\s\n]/.test(link));
  assert.equal(decodeURIComponent(link.split("text=")[1]), text);
  assert.doesNotMatch(buildReminderMessage({ merchant: "m", partyName: "A", amountMinor: 100n, dueOn: null }), /due on|adaigi/);
});

const cash = (account: CashLike["account"], direction: "IN" | "OUT", rupees: number, occurredOn: string, category: CashLike["category"] = "OTHER"): CashLike =>
  ({ account, direction, amountMinor: BigInt(rupees) * 100n, category, occurredOn });

test("cash book keeps day-wise running balances per account with an opening entry", () => {
  const entries = [
    cash("CASH", "IN", 1_000, "2026-11-01", "OPENING"),
    cash("CASH", "IN", 500, "2026-11-01", "SALES"),
    cash("CASH", "OUT", 200, "2026-11-03", "EXPENSE"),
    cash("BANK", "IN", 9_999, "2026-11-03", "COURIER_REMITTANCE"),
    cash("CASH", "OUT", 100, "2026-11-03", "OWNER_DRAW"),
    cash("CASH", "IN", 50, "2026-12-01", "SALES"),
  ];
  const days = dailyCashbook(entries, "CASH");
  assert.deepEqual(days.map((day) => [day.date, day.openingMinor, day.inMinor, day.outMinor, day.closingMinor]), [
    ["2026-11-01", 100_000n, 50_000n, 0n, 150_000n],
    ["2026-11-03", 150_000n, 0n, 30_000n, 120_000n],
    ["2026-12-01", 120_000n, 5_000n, 0n, 125_000n],
  ]);
  for (const day of days) assert.equal(day.openingMinor + day.inMinor - day.outMinor, day.closingMinor);
  assert.deepEqual(cashPosition(entries), { CASH: 125_000n, BANK: 999_900n, WALLET: 0n });
  assert.equal(dailyCashbook(entries, "WALLET").length, 0);
  const months = monthlyCashTotals(entries);
  assert.deepEqual(months.map((month) => [month.month, month.inMinor, month.outMinor]), [
    ["2026-11", 1_049_900n, 30_000n], ["2026-12", 5_000n, 0n],
  ]);
  assert.equal(months[0].byCategory.EXPENSE, -20_000n);
});

test("a reversed cash entry nets to zero on the account", () => {
  const entries = [cash("CASH", "OUT", 300, "2026-11-01", "EXPENSE"), cash("CASH", "IN", 300, "2026-11-02", "EXPENSE")];
  assert.equal(cashPosition(entries).CASH, 0n);
});
