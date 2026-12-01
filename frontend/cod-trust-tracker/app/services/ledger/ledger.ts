// Pure khata (ledger) rules. No database access, so every rule here is unit-tested.
//
// Sign convention (DigiKhata / Urdu khata semantics), the same for every party kind:
//   GAVE = "you gave": the merchant gave goods, credit or money to the party.
//   GOT  = "you got": the merchant received money or goods from the party.
//   net  = sum(GAVE) - sum(GOT), in integer minor units.
//   net > 0: the party owes the merchant ("you will get").  net < 0: the merchant owes the party ("you will give").
// Customer: a credit sale is GAVE (receivable rises); a payment received is GOT (receivable falls).
// Supplier: a bill or goods received is GOT (payable rises); a payment made is GAVE (payable falls).

export const MAX_AMOUNT_MINOR = 9_999_999_999_999n; // Rs 99,999,999,999.99
export const REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const partyKinds = ["CUSTOMER", "SUPPLIER", "COURIER", "OTHER"] as const;
export const methods = ["CASH", "BANK", "COD_REMITTANCE", "JAZZCASH", "EASYPAISA", "CHEQUE", "OTHER"] as const;
export type PartyKind = (typeof partyKinds)[number];
export type Direction = "GAVE" | "GOT";
export type Method = (typeof methods)[number];

export const cleanKind = (value: string | null): PartyKind | null =>
  (partyKinds as readonly string[]).includes(value ?? "") ? (value as PartyKind) : null;

export class LedgerInputError extends Error {}

// ---- money ---------------------------------------------------------------

/** Parses a rupee string such as "12,500", "Rs 1,250.5" or "PKR 99.99" into minor units without floats. */
export function parseRupees(value: unknown, label = "Amount"): bigint {
  const text = typeof value === "string" ? value.trim().replace(/^(?:rs\.?|pkr)\s*/i, "") : "";
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(text)) {
    throw new LedgerInputError(`${label} must be a positive rupee amount with at most two decimals, such as 12500 or 1250.50.`);
  }
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (minor <= 0n) throw new LedgerInputError(`${label} must be greater than zero.`);
  if (minor > MAX_AMOUNT_MINOR) throw new LedgerInputError(`${label} is too large.`);
  return minor;
}

/** Formats minor units as "12,500" or "12,500.50" (no currency symbol). Negative values keep their sign. */
export function formatMinor(minor: bigint): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = abs % 100n;
  return `${negative ? "-" : ""}${whole}${cents === 0n ? "" : `.${cents.toString().padStart(2, "0")}`}`;
}

export const formatRupees = (minor: bigint) => `Rs ${formatMinor(minor)}`;

// ---- dates (calendar days as YYYY-MM-DD, no time zones) ------------------

export function parseDay(value: unknown, label = "Date"): string {
  const text = typeof value === "string" ? value.trim() : "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    if (date.toISOString().slice(0, 10) === text && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 2100) return text;
  }
  throw new LedgerInputError(`${label} must be a valid date (YYYY-MM-DD).`);
}

export function dayNumber(day: string): number {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000;
}

export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);

export function karachiToday(now = new Date()): string {
  return new Date(now.getTime() + 5 * 3_600_000).toISOString().slice(0, 10);
}

export function karachiDayAfter(day: string, days: number): string {
  return new Date((dayNumber(day) + days) * 86_400_000).toISOString().slice(0, 10);
}

// ---- balances --------------------------------------------------------------

export interface EntryLike {
  id: string;
  direction: Direction;
  amountMinor: bigint;
  occurredOn: string;
  dueOn: string | null;
  reversesEntryId: string | null;
}

export const signedMinor = (entry: Pick<EntryLike, "direction" | "amountMinor">) =>
  entry.direction === "GAVE" ? entry.amountMinor : -entry.amountMinor;

/** Derived balance. Never stored: always the sum of the append-only entries. */
export function balanceMinor(entries: readonly Pick<EntryLike, "direction" | "amountMinor">[]): bigint {
  return entries.reduce((sum, entry) => sum + signedMinor(entry), 0n);
}

export type BalanceSide = "GET" | "GIVE" | "SETTLED";

export function describeBalance(net: bigint): { side: BalanceSide; amountMinor: bigint } {
  if (net > 0n) return { side: "GET", amountMinor: net };
  if (net < 0n) return { side: "GIVE", amountMinor: -net };
  return { side: "SETTLED", amountMinor: 0n };
}

export function balanceLabel(net: bigint) {
  const { side, amountMinor } = describeBalance(net);
  if (side === "SETTLED") return "Settled";
  return `${side === "GET" ? "You will get" : "You will give"} ${formatRupees(amountMinor)}`;
}

/** What each side of a payment is called for a given party kind, for form labels. */
export function directionMeaning(kind: PartyKind, direction: Direction) {
  if (kind === "SUPPLIER") return direction === "GOT" ? "Bill or goods received (you owe more)" : "Payment made to supplier (you owe less)";
  return direction === "GAVE" ? "Credit given or goods supplied (they owe more)" : "Payment received (they owe less)";
}

/** Totals across parties: parties with a positive net are "you will get", negative are "you will give". */
export function totalsFromNets(nets: readonly bigint[]) {
  let youWillGet = 0n;
  let youWillGive = 0n;
  for (const net of nets) {
    if (net > 0n) youWillGet += net;
    else youWillGive -= net;
  }
  return { youWillGet, youWillGive };
}

/** Which cash movement a party entry causes: customer GOT or supplier GAVE move money; credit and bills do not. */
export function cashDirectionFor(kind: PartyKind, direction: Direction): "IN" | "OUT" | null {
  if (kind === "CUSTOMER") return direction === "GOT" ? "IN" : null;
  if (kind === "SUPPLIER") return direction === "GAVE" ? "OUT" : null;
  return direction === "GOT" ? "IN" : "OUT";
}

export function defaultAccountFor(method: Method): "CASH" | "BANK" | "WALLET" {
  if (method === "CASH") return "CASH";
  if (method === "JAZZCASH" || method === "EASYPAISA") return "WALLET";
  return "BANK";
}

/** The entry that undoes another: same party and amount, opposite direction. */
export function reversalOf(entry: { id: string; direction: Direction; amountMinor: bigint; sourceType: string }) {
  if (entry.sourceType === "REVERSAL") throw new LedgerInputError("A reversal entry cannot be reversed. Record a new entry instead.");
  return {
    direction: (entry.direction === "GAVE" ? "GOT" : "GAVE") as Direction,
    amountMinor: entry.amountMinor,
    reversesEntryId: entry.id,
  };
}

// ---- ageing ----------------------------------------------------------------

export const ageingBuckets = ["current", "1-30", "31-60", "61-90", "90+"] as const;
export type AgeingBucket = (typeof ageingBuckets)[number];

export function bucketFor(daysOverdue: number): AgeingBucket {
  if (daysOverdue <= 0) return "current";
  if (daysOverdue <= 30) return "1-30";
  if (daysOverdue <= 60) return "31-60";
  if (daysOverdue <= 90) return "61-90";
  return "90+";
}

export interface OpenCharge {
  entryId: string;
  dueOn: string;
  remainingMinor: bigint;
  daysOverdue: number;
  bucket: AgeingBucket;
}

export interface Ageing {
  buckets: Record<AgeingBucket, bigint>;
  openCharges: OpenCharge[];
  outstandingMinor: bigint;
  /** Payments beyond all charges (advances), kept separate so they never hide an overdue amount. */
  unallocatedCreditMinor: bigint;
}

/**
 * FIFO ageing. "Charges" are entries that raise the balance owed in the chosen direction
 * (GAVE for receivables, GOT for payables); "payments" are entries in the other direction.
 * Reversed entries and their reversal entries are removed first, since they cancel exactly.
 * Payments settle the oldest charge first (by due date, then entry date, then id).
 */
export function ageEntries(
  entries: readonly EntryLike[],
  asOf: string,
  chargeDirection: Direction = "GAVE",
): Ageing {
  const reversed = new Set(entries.flatMap((entry) => (entry.reversesEntryId ? [entry.reversesEntryId] : [])));
  const live = entries.filter((entry) => !entry.reversesEntryId && !reversed.has(entry.id));
  const charges = live
    .filter((entry) => entry.direction === chargeDirection)
    .map((entry) => ({ entry, dueOn: entry.dueOn ?? entry.occurredOn }))
    .sort((left, right) => left.dueOn.localeCompare(right.dueOn)
      || left.entry.occurredOn.localeCompare(right.entry.occurredOn) || left.entry.id.localeCompare(right.entry.id));
  let credit = live.filter((entry) => entry.direction !== chargeDirection).reduce((sum, entry) => sum + entry.amountMinor, 0n);

  const buckets = Object.fromEntries(ageingBuckets.map((bucket) => [bucket, 0n])) as Record<AgeingBucket, bigint>;
  const openCharges: OpenCharge[] = [];
  for (const { entry, dueOn } of charges) {
    const applied = credit < entry.amountMinor ? credit : entry.amountMinor;
    credit -= applied;
    const remainingMinor = entry.amountMinor - applied;
    if (remainingMinor === 0n) continue;
    const daysOverdue = daysBetween(dueOn, asOf);
    const bucket = bucketFor(daysOverdue);
    buckets[bucket] += remainingMinor;
    openCharges.push({ entryId: entry.id, dueOn, remainingMinor, daysOverdue, bucket });
  }
  return {
    buckets, openCharges, unallocatedCreditMinor: credit,
    outstandingMinor: openCharges.reduce((sum, charge) => sum + charge.remainingMinor, 0n),
  };
}

// ---- statement ---------------------------------------------------------------

export interface StatementRow<T> { entry: T; runningMinor: bigint }

export function buildStatement<T extends Pick<EntryLike, "direction" | "amountMinor" | "occurredOn">>(
  entries: readonly T[], from: string, to: string,
) {
  const openingMinor = balanceMinor(entries.filter((entry) => entry.occurredOn < from));
  let running = openingMinor;
  const rows: StatementRow<T>[] = [];
  for (const entry of entries.filter((item) => item.occurredOn >= from && item.occurredOn <= to)) {
    running += signedMinor(entry);
    rows.push({ entry, runningMinor: running });
  }
  return { openingMinor, closingMinor: running, rows };
}

// ---- phone and reminders ------------------------------------------------------

export const phoneHint = (recipient: string) => recipient.slice(-2);

export function reminderAllowed(lastSentAt: Date | null, now = new Date()) {
  return !lastSentAt || now.getTime() - lastSentAt.getTime() >= REMINDER_INTERVAL_MS;
}

export function merchantLabel(shop: string) {
  return shop.replace(/\.myshopify\.com$/i, "");
}

/** Bilingual (Roman Urdu, then English) payment reminder. No buyer data other than the party name the merchant typed. */
export function buildReminderMessage(input: { merchant: string; partyName: string; amountMinor: bigint; dueOn: string | null }) {
  const amount = formatRupees(input.amountMinor);
  const dueUrdu = input.dueOn ? ` (adaigi ki tareekh ${input.dueOn})` : "";
  const dueEnglish = input.dueOn ? `, due on ${input.dueOn}` : "";
  return [
    `Assalam o Alaikum ${input.partyName}, aap ka baqaya ${amount} hai${dueUrdu}. Meherbani farma kar jald ada kar dein. Shukriya.`,
    `Hello ${input.partyName}, this is a friendly reminder that ${amount} is outstanding${dueEnglish}. Please arrange payment soon. Thank you.`,
    `- ${input.merchant}`,
  ].join("\n\n");
}

export const waLink = (recipient: string, text: string) => `https://wa.me/${recipient}?text=${encodeURIComponent(text)}`;
