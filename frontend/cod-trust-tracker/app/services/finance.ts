import { parseCsv } from "./csv";

const MAX_ENTRY_MINOR = 999_999_999_999_999n;

export const REMITTANCE_HEADERS = [
  "batch_reference",
  "payout_date",
  "payout_reference",
  "currency",
  "row_reference",
  "tracking_number",
  "collected_minor",
  "freight_minor",
  "fees_minor",
  "income_withholding_minor",
  "sales_withholding_minor",
  "service_tax_minor",
  "adjustment_minor",
  "net_minor",
] as const;

export const BANK_HEADERS = [
  "credit_reference",
  "booked_date",
  "payout_reference",
  "currency",
  "amount_minor",
] as const;

export class FinanceInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FinanceInputError";
  }
}

function csvError(record: number, field: string, reason: string) {
  return new FinanceInputError(`CSV record ${record}: ${field} ${reason}.`);
}

function reference(value: string, field: string, record: number, optional = false) {
  const text = value.trim();
  if (optional && text === "") return null;
  if (!text || text.length > 120 || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw csvError(record, field, "must contain 1–120 visible characters");
  }
  return text;
}

function date(value: string, field: string, record: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") {
    throw csvError(record, field, "must be a date in YYYY-MM-DD format");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw csvError(record, field, "must be a valid date");
  }
  return parsed;
}

function currency(value: string, record: number) {
  if (!/^[A-Z]{3}$/.test(value)) {
    throw csvError(record, "currency", "must be a three-letter uppercase currency code");
  }
  return value;
}

export function parseMinor(value: string, minimum: bigint, maximum = MAX_ENTRY_MINOR) {
  if (!/^-?(?:0|[1-9]\d{0,18})$/.test(value)) throw new FinanceInputError("Enter an integer amount in minor units.");
  const amount = BigInt(value);
  if (amount < minimum || amount > maximum) throw new FinanceInputError("The amount is outside the supported range.");
  return amount;
}

function minor(value: string, field: string, record: number, minimum = 0n) {
  try {
    return parseMinor(value, minimum);
  } catch {
    throw csvError(record, field, "must be an integer amount in minor units within the supported range");
  }
}

export interface RemittanceRowInput {
  sourceLine: number;
  rowReference: string;
  trackingNumber: string;
  collectedMinor: bigint;
  freightMinor: bigint;
  feesMinor: bigint;
  incomeWithholdingMinor: bigint;
  salesWithholdingMinor: bigint;
  serviceTaxMinor: bigint;
  adjustmentMinor: bigint;
  netMinor: bigint;
}

export interface RemittanceInput {
  batchReference: string;
  payoutReference: string | null;
  payoutDate: Date;
  currency: string;
  netMinor: bigint;
  rows: RemittanceRowInput[];
}

export function parseRemittanceCsv(input: string): RemittanceInput[] {
  const batches = new Map<string, RemittanceInput & { rowReferences: Set<string> }>();
  // One parcel can be paid once: a tracking number collected twice in a file is rejected, never silently settled twice.
  // A zero-collection row (a signed adjustment against a parcel) may repeat a tracking number.
  const trackingLines = new Map<string, number>();
  parseCsv(input, REMITTANCE_HEADERS).forEach((fields, index) => {
    const sourceLine = index + 2;
    const [batch, payout, payoutId, code, row, tracking, collected, freight, fees, income, sales, tax, adjustment, net] = fields;
    const batchReference = reference(batch, "batch_reference", sourceLine)!;
    const payoutDate = date(payout, "payout_date", sourceLine);
    const payoutReference = reference(payoutId, "payout_reference", sourceLine, true);
    const currencyCode = currency(code, sourceLine);
    const entry: RemittanceRowInput = {
      sourceLine,
      rowReference: reference(row, "row_reference", sourceLine)!,
      trackingNumber: reference(tracking, "tracking_number", sourceLine)!,
      collectedMinor: minor(collected, "collected_minor", sourceLine),
      freightMinor: minor(freight, "freight_minor", sourceLine),
      feesMinor: minor(fees, "fees_minor", sourceLine),
      incomeWithholdingMinor: minor(income, "income_withholding_minor", sourceLine),
      salesWithholdingMinor: minor(sales, "sales_withholding_minor", sourceLine),
      serviceTaxMinor: minor(tax, "service_tax_minor", sourceLine),
      adjustmentMinor: minor(adjustment, "adjustment_minor", sourceLine, -MAX_ENTRY_MINOR),
      netMinor: minor(net, "net_minor", sourceLine, -MAX_ENTRY_MINOR),
    };
    const deductions = entry.freightMinor + entry.feesMinor + entry.incomeWithholdingMinor
      + entry.salesWithholdingMinor + entry.serviceTaxMinor;
    if (entry.collectedMinor - deductions + entry.adjustmentMinor !== entry.netMinor) {
      throw csvError(sourceLine, "net_minor", "must equal collected less deductions plus the signed adjustment");
    }
    let current = batches.get(batchReference);
    if (current) {
      if (current.currency !== currencyCode || current.payoutDate.getTime() !== payoutDate.getTime()
        || current.payoutReference !== payoutReference) {
        throw csvError(sourceLine, "batch_reference", "has conflicting payout details");
      }
      if (current.rowReferences.has(entry.rowReference)) {
        throw csvError(sourceLine, "row_reference", "must be unique within a batch");
      }
    } else {
      current = { batchReference, payoutReference, payoutDate, currency: currencyCode, netMinor: 0n, rows: [], rowReferences: new Set() };
      batches.set(batchReference, current);
    }
    if (entry.collectedMinor > 0n) {
      const firstLine = trackingLines.get(entry.trackingNumber);
      if (firstLine !== undefined) {
        throw csvError(sourceLine, "tracking_number", `collects the same tracking number as CSV record ${firstLine}; a parcel can be collected once per file`);
      }
      trackingLines.set(entry.trackingNumber, sourceLine);
    }
    current.rows.push(entry);
    current.rowReferences.add(entry.rowReference);
    current.netMinor += entry.netMinor;
  });
  return Array.from(batches.values(), (batch) => ({
    batchReference: batch.batchReference, payoutDate: batch.payoutDate, payoutReference: batch.payoutReference,
    currency: batch.currency, netMinor: batch.netMinor, rows: batch.rows,
  }));
}

export function parseBankCreditCsv(input: string) {
  const references = new Set<string>();
  return parseCsv(input, BANK_HEADERS).map((fields, index) => {
    const sourceLine = index + 2;
    const [credit, booked, payout, code, amount] = fields;
    const creditReference = reference(credit, "credit_reference", sourceLine)!;
    if (references.has(creditReference)) throw csvError(sourceLine, "credit_reference", "must be unique within the file");
    references.add(creditReference);
    return {
      sourceLine,
      creditReference,
      bookedDate: date(booked, "booked_date", sourceLine),
      payoutReference: reference(payout, "payout_reference", sourceLine, true),
      currency: currency(code, sourceLine),
      amountMinor: minor(amount, "amount_minor", sourceLine, 1n),
    };
  });
}

export interface AllocationSide {
  id: string;
  currency: string;
  payoutReference: string | null;
  totalMinor: bigint;
  allocatedMinor: bigint;
  date: Date;
}

export function suggestExactMatches(remittances: AllocationSide[], credits: AllocationSide[]) {
  function groupByReference(records: AllocationSide[]) {
    const groups = new Map<string, AllocationSide[]>();
    for (const record of records) {
      if (record.payoutReference === null) continue;
      const key = `${record.currency}:${record.payoutReference}`;
      const group = groups.get(key) ?? [];
      group.push(record);
      groups.set(key, group);
    }
    return groups;
  }
  const bankGroups = groupByReference(credits);
  const matches = [];
  for (const [key, batches] of groupByReference(remittances)) {
    const banks = bankGroups.get(key);
    if (batches.length !== 1 || banks?.length !== 1) continue;
    const [batch] = batches;
    const [bank] = banks;
    if (batch.totalMinor > 0n && batch.totalMinor === bank.totalMinor && batch.allocatedMinor === 0n
      && bank.allocatedMinor === 0n && bank.date >= batch.date) {
      matches.push({ remittanceId: batch.id, bankCreditId: bank.id, amountMinor: batch.totalMinor });
    }
  }
  return matches;
}

export function verifyAllocation(batch: AllocationSide, bank: AllocationSide, amountMinor: bigint) {
  if (batch.currency !== bank.currency) throw new FinanceInputError("The remittance and bank credit currencies must match.");
  if (amountMinor <= 0n || amountMinor > batch.totalMinor - batch.allocatedMinor
    || amountMinor > bank.totalMinor - bank.allocatedMinor) {
    throw new FinanceInputError("The allocation must be positive and fit both remaining balances.");
  }
}

export function safeCsv(rows: readonly (readonly (string | bigint | number | null)[])[]) {
  return rows.map((row) => row.map((cell) => {
    let text = String(cell ?? "");
    if (typeof cell === "string" && (/^[\s\p{Cf}]*[=+@-]/u.test(text) || /^[\t\r\n]/.test(text))) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n") + "\r\n";
}

export function summarizeFinanceClose(
  entries: Pick<RemittanceRowInput, "collectedMinor" | "freightMinor" | "feesMinor" | "incomeWithholdingMinor" | "salesWithholdingMinor" | "serviceTaxMinor" | "adjustmentMinor">[],
  remittances: { netMinor: bigint; allocatedMinor: bigint }[],
  credits: { amountMinor: bigint; allocatedMinor: bigint }[],
  openDisputes: number,
) {
  let collectedMinor = 0n;
  let deductionsMinor = 0n;
  let adjustmentMinor = 0n;
  for (const row of entries) {
    collectedMinor += row.collectedMinor;
    deductionsMinor += row.freightMinor + row.feesMinor + row.incomeWithholdingMinor + row.salesWithholdingMinor + row.serviceTaxMinor;
    adjustmentMinor += row.adjustmentMinor;
  }
  let declaredNetMinor = 0n;
  let bankVerifiedMinor = 0n;
  let openToVerifyMinor = 0n;
  for (const batch of remittances) {
    declaredNetMinor += batch.netMinor;
    bankVerifiedMinor += batch.allocatedMinor;
    if (batch.netMinor > 0n) openToVerifyMinor += batch.netMinor - batch.allocatedMinor;
  }
  let bankCreditsMinor = 0n;
  let unallocatedCreditsMinor = 0n;
  for (const credit of credits) {
    bankCreditsMinor += credit.amountMinor;
    unallocatedCreditsMinor += credit.amountMinor - credit.allocatedMinor;
  }
  return {
    collectedMinor: collectedMinor.toString(), deductionsMinor: deductionsMinor.toString(), adjustmentMinor: adjustmentMinor.toString(),
    declaredNetMinor: declaredNetMinor.toString(), bankVerifiedMinor: bankVerifiedMinor.toString(), openToVerifyMinor: openToVerifyMinor.toString(),
    bankCreditsMinor: bankCreditsMinor.toString(), unallocatedCreditsMinor: unallocatedCreditsMinor.toString(), openDisputes,
  };
}
