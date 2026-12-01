import { MAX_CSV_BYTES } from "./csv";

const MAX_ROWS = 2_000;
const MAX_MINOR = 999_999_999_999_999n;

export const INVOICE_STATUSES = ["DRAFT", "POSTED", "PARTIALLY_PAID", "PAID", "DISPUTED"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const LINE_STATUSES = ["MATCHED", "UNMATCHED", "AMOUNT_MISMATCH", "DUPLICATE_ACROSS_INVOICES"] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

export class CourierInvoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CourierInvoiceError";
  }
}

/** Convert rupees such as "1,250.99" to minor units without floating point. */
export function parseRupeesToMinor(input: string, field = "amount", allowNegative = false): bigint {
  const text = input.trim().replace(/^(?:pkr|rs\.?)\s*/i, "").replace(/,/g, "");
  if (text === "") throw new CourierInvoiceError(`${field} is empty.`);
  const match = /^(-?)(\d{1,15})(?:\.(\d+))?$/.exec(text);
  if (!match) throw new CourierInvoiceError(`${field} "${input.trim().slice(0, 30)}" is not a rupee amount.`);
  const [, sign, whole, fraction = ""] = match;
  if (/[^0]/.test(fraction.slice(2))) throw new CourierInvoiceError(`${field} must have at most 2 decimal places.`);
  const minor = BigInt(whole + fraction.slice(0, 2).padEnd(2, "0"));
  if (sign && minor !== 0n && !allowNegative) throw new CourierInvoiceError(`${field} cannot be negative.`);
  if (minor > MAX_MINOR) throw new CourierInvoiceError(`${field} is outside the supported range.`);
  return sign ? -minor : minor;
}

export interface InvoiceLineInput {
  sourceLine: number;
  trackingNumber: string;
  codMinor: bigint;
  deliveryChargeMinor: bigint;
  returnChargeMinor: bigint;
  taxMinor: bigint;
}

const COLUMN_ALIASES: Record<"tracking" | "cod" | "delivery" | "return" | "tax", string[]> = {
  tracking: ["tracking_number", "tracking", "tracking_no", "tracking_id", "cn", "cn_number", "cn_no", "consignment", "consignment_number", "consignment_no", "awb"],
  cod: ["cod", "cod_amount", "cod_collected", "collected", "collected_amount"],
  delivery: ["delivery_charges", "delivery_charge", "delivery_fee", "fee", "fees", "freight"],
  return: ["return_charges", "return_charge", "return_fee"],
  tax: ["gst", "tax", "sales_tax", "service_tax"],
};

function normalizeHeader(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

export function tokenizeCsv(input: string): string[][] {
  if (new TextEncoder().encode(input).length > MAX_CSV_BYTES) throw new CourierInvoiceError("Use a CSV file of 1 MB or less.");
  const csv = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  let record: string[] = [];
  let value = "";
  let inQuotes = false;
  let closed = false;
  let pending = false;
  const endField = () => { record.push(value); value = ""; closed = false; };
  const endRecord = () => {
    endField();
    if (record.some((cell) => cell.trim() !== "")) records.push(record);
    record = [];
    pending = false;
    if (records.length > MAX_ROWS + 1) throw new CourierInvoiceError(`Use at most ${MAX_ROWS} data records per import.`);
  };
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    pending = true;
    if (inQuotes) {
      if (ch !== '"') value += ch;
      else if (csv[i + 1] === '"') { value += '"'; i++; }
      else { inQuotes = false; closed = true; }
    } else if (ch === ",") endField();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      endRecord();
    } else if (closed || (ch === '"' && value.length > 0)) throw new CourierInvoiceError("The CSV contains invalid quoting.");
    else if (ch === '"') inQuotes = true;
    else value += ch;
  }
  if (inQuotes) throw new CourierInvoiceError("The CSV contains an unclosed quoted field.");
  if (pending) endRecord();
  return records;
}

export function parseInvoiceCsv(input: string): InvoiceLineInput[] {
  const [header, ...rows] = tokenizeCsv(input);
  if (!header) throw new CourierInvoiceError("The CSV is empty.");
  const columns = new Map<keyof typeof COLUMN_ALIASES, number>();
  header.forEach((raw, index) => {
    const name = normalizeHeader(raw);
    for (const key of Object.keys(COLUMN_ALIASES) as (keyof typeof COLUMN_ALIASES)[]) {
      if (!COLUMN_ALIASES[key].includes(name)) continue;
      if (columns.has(key)) throw new CourierInvoiceError(`The CSV has more than one ${key} column ("${raw.trim()}").`);
      columns.set(key, index);
    }
  });
  if (!columns.has("tracking")) throw new CourierInvoiceError("The CSV needs a tracking column (tracking_number, cn or consignment).");
  if (!columns.has("cod")) throw new CourierInvoiceError("The CSV needs a COD column (cod or cod_amount).");
  if (rows.length === 0) throw new CourierInvoiceError("Add at least one CSV data record.");
  const seen = new Set<string>();
  return rows.map((row, index) => {
    const sourceLine = index + 2;
    if (row.length !== header.length) throw new CourierInvoiceError(`CSV record ${sourceLine} has the wrong number of fields.`);
    const cell = (key: keyof typeof COLUMN_ALIASES) => {
      const at = columns.get(key);
      return at === undefined ? "" : row[at].trim();
    };
    const amount = (key: keyof typeof COLUMN_ALIASES, required: boolean) => {
      const text = cell(key);
      if (text === "" && !required) return 0n;
      try {
        return parseRupeesToMinor(text, key);
      } catch (error) {
        throw new CourierInvoiceError(`CSV record ${sourceLine}: ${(error as Error).message}`);
      }
    };
    const trackingNumber = cell("tracking");
    if (!trackingNumber || trackingNumber.length > 120 || /[\p{Cc}\p{Cf}]/u.test(trackingNumber)) {
      throw new CourierInvoiceError(`CSV record ${sourceLine}: tracking number must contain 1-120 visible characters.`);
    }
    if (seen.has(trackingNumber)) throw new CourierInvoiceError(`CSV record ${sourceLine}: tracking number ${trackingNumber} appears twice in this invoice.`);
    seen.add(trackingNumber);
    return {
      sourceLine, trackingNumber,
      codMinor: amount("cod", true),
      deliveryChargeMinor: amount("delivery", false),
      returnChargeMinor: amount("return", false),
      taxMinor: amount("tax", false),
    };
  });
}

export interface InvoiceHeader {
  grossCodMinor: bigint;
  deliveryChargesMinor: bigint;
  returnChargesMinor: bigint;
  taxMinor: bigint;
  otherDeductionsMinor: bigint;
  netPayableMinor: bigint;
}

export function computeNet(header: Omit<InvoiceHeader, "netPayableMinor">) {
  return header.grossCodMinor - header.deliveryChargesMinor - header.returnChargesMinor - header.taxMinor - header.otherDeductionsMinor;
}

export interface Reconciliation {
  balanced: boolean;
  /** header minus lines, per component; "net" compares header net to the net its own components imply. */
  differences: { gross: bigint; delivery: bigint; return: bigint; tax: bigint; net: bigint };
  /** Sum of absolute component differences; 0 when balanced. */
  differenceMinor: bigint;
}

const abs = (value: bigint) => (value < 0n ? -value : value);

export function reconcileHeader(header: InvoiceHeader, lines: readonly InvoiceLineInput[]): Reconciliation {
  const sum = (pick: (line: InvoiceLineInput) => bigint) => lines.reduce((total, line) => total + pick(line), 0n);
  const differences = {
    gross: header.grossCodMinor - sum((line) => line.codMinor),
    delivery: header.deliveryChargesMinor - sum((line) => line.deliveryChargeMinor),
    return: header.returnChargesMinor - sum((line) => line.returnChargeMinor),
    tax: header.taxMinor - sum((line) => line.taxMinor),
    net: header.netPayableMinor - computeNet(header),
  };
  const differenceMinor = Object.values(differences).reduce((total, value) => total + abs(value), 0n);
  return { balanced: differenceMinor === 0n && header.netPayableMinor >= 0n, differences, differenceMinor };
}

export interface ShipmentRef {
  id: string;
  codMinor: bigint;
  currency: string;
  orderName: string | null;
}

export interface ClassifiedLine extends InvoiceLineInput {
  shipmentId: string | null;
  orderName: string | null;
  lineStatus: LineStatus;
  note: string | null;
}

/**
 * Classify lines. Priority UNMATCHED, DUPLICATE_ACROSS_INVOICES, AMOUNT_MISMATCH;
 * every reason found is kept in the note. Nothing is resolved automatically.
 */
export function classifyLines(
  lines: readonly InvoiceLineInput[],
  shipments: ReadonlyMap<string, ShipmentRef>,
  postedElsewhere: ReadonlyMap<string, string>,
  currency: string,
): ClassifiedLine[] {
  return lines.map((line) => {
    const shipment = shipments.get(line.trackingNumber) ?? null;
    const notes: string[] = [];
    let status: LineStatus = "MATCHED";
    if (!shipment) {
      status = "UNMATCHED";
      notes.push("No shipment with this tracking number on this courier account.");
    }
    const other = postedElsewhere.get(line.trackingNumber);
    if (other) {
      if (status === "MATCHED") status = "DUPLICATE_ACROSS_INVOICES";
      notes.push(`Already on posted invoice ${other}.`);
    }
    if (shipment && (shipment.codMinor !== line.codMinor || shipment.currency !== currency)) {
      if (status === "MATCHED") status = "AMOUNT_MISMATCH";
      notes.push(shipment.currency !== currency
        ? `Shipment currency is ${shipment.currency}, invoice is ${currency}.`
        : `Invoice COD ${line.codMinor} differs from shipment COD ${shipment.codMinor} (minor units).`);
    }
    return { ...line, shipmentId: shipment?.id ?? null, orderName: shipment?.orderName ?? null, lineStatus: status, note: notes.join(" ") || null };
  });
}

/** Delivered shipments (already filtered to the account and period) that no invoice line covers. */
export function findNotInvoiced<T extends { trackingNumber: string }>(delivered: readonly T[], invoiced: ReadonlySet<string>) {
  return delivered.filter((shipment) => !invoiced.has(shipment.trackingNumber));
}

export function paymentDerivedStatus(netMinor: bigint, paidMinor: bigint, disputed: boolean): InvoiceStatus {
  if (disputed) return "DISPUTED";
  if (paidMinor >= netMinor && netMinor > 0n) return "PAID";
  if (paidMinor > 0n) return "PARTIALLY_PAID";
  return "POSTED";
}

export function assertPaymentAllowed(status: string, netMinor: bigint, paidMinor: bigint, amountMinor: bigint) {
  if (status === "DRAFT") throw new CourierInvoiceError("Post the invoice before recording payments.");
  if (amountMinor <= 0n) throw new CourierInvoiceError("The payment amount must be greater than zero.");
  if (paidMinor + amountMinor > netMinor) {
    throw new CourierInvoiceError(`This payment would overpay the invoice by ${(paidMinor + amountMinor - netMinor).toString()} minor units.`);
  }
}

export const AGING_BUCKETS = ["0-15", "16-30", "31-60", "60+"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** Age in whole days from the end of the invoice period. */
export function agingBucket(periodEnd: Date, now: Date): AgingBucket {
  const days = Math.max(0, Math.floor((now.getTime() - periodEnd.getTime()) / 86_400_000));
  if (days <= 15) return "0-15";
  if (days <= 30) return "16-30";
  if (days <= 60) return "31-60";
  return "60+";
}

export function invoiceFingerprint(accountId: string, invoiceNumber: string, currency: string, periodStart: string, periodEnd: string, header: InvoiceHeader, lines: readonly InvoiceLineInput[]) {
  const parts = [accountId, invoiceNumber, currency, periodStart, periodEnd, header.grossCodMinor, header.deliveryChargesMinor,
    header.returnChargesMinor, header.taxMinor, header.otherDeductionsMinor, header.netPayableMinor].map(String);
  const rows = [...lines].sort((a, b) => (a.trackingNumber < b.trackingNumber ? -1 : 1))
    .map((line) => [line.trackingNumber, line.codMinor, line.deliveryChargeMinor, line.returnChargeMinor, line.taxMinor].join("\u0001"));
  return [...parts, ...rows].join("\u0000");
}

export function parseIsoDate(value: string, label: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "2000-01-01") throw new CourierInvoiceError(`${label} must be a date in YYYY-MM-DD format.`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new CourierInvoiceError(`${label} must be a valid date.`);
  return parsed;
}

export const HEADER_FIELDS = ["grossCodMinor", "deliveryChargesMinor", "returnChargesMinor", "taxMinor", "otherDeductionsMinor", "netPayableMinor"] as const;
