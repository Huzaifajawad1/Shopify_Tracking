import { LedgerInputError, dayNumber, parseDay } from "./ledger/ledger";

export const defaultExpenseCategories = [
  "Rent", "Salaries", "Electricity", "Packaging", "Marketing", "Courier charges", "Miscellaneous",
] as const;

export const maxAttachmentBytes = 2 * 1024 * 1024;

export function categoryName(value: unknown) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > 60) throw new LedgerInputError("Enter a category name of at most 60 characters.");
  return { name, nameKey: name.toLowerCase() };
}

const bytesStartWith = (bytes: Uint8Array, signature: readonly number[], offset = 0) =>
  signature.every((byte, index) => bytes[offset + index] === byte);

/** The stored type comes from the file's own bytes, never from the browser's claim. Returns null for anything else. */
export function sniffAttachment(bytes: Uint8Array): { contentType: string; extension: string } | null {
  if (bytesStartWith(bytes, [0xff, 0xd8, 0xff])) return { contentType: "image/jpeg", extension: "jpg" };
  if (bytesStartWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { contentType: "image/png", extension: "png" };
  if (bytesStartWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { contentType: "application/pdf", extension: "pdf" };
  if (bytesStartWith(bytes, [0x52, 0x49, 0x46, 0x46]) && bytesStartWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { contentType: "image/webp", extension: "webp" };
  }
  return null;
}

export function validateAttachment(bytes: Uint8Array) {
  if (bytes.byteLength === 0) throw new LedgerInputError("The attached file is empty.");
  if (bytes.byteLength > maxAttachmentBytes) throw new LedgerInputError("The receipt must be 2 MB or smaller.");
  const kind = sniffAttachment(bytes);
  if (!kind) throw new LedgerInputError("Attach a JPEG, PNG, WebP or PDF receipt.");
  return kind;
}

export const monthOf = (isoDay: string) => isoDay.slice(0, 7);

export function parseMonth(value: unknown, label = "Start month") {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}$/.test(text)) throw new LedgerInputError(`${label} must look like 2026-12.`);
  parseDay(`${text}-01`, label);
  return text;
}

export function parseDayOfMonth(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,2}$/.test(text) || Number(text) < 1 || Number(text) > 28) throw new LedgerInputError("Day of month must be 1 to 28.");
  return Number(text);
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthFromIndex = (index: number) => `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
export const maxCatchUpMonths = 24;

/**
 * The monthly occurrences of a recurring expense that have fallen due by `today` (YYYY-MM-DD, Karachi).
 * An occurrence is due on its day of month, so December 5 is not due on December 4. At most the latest 24 months are
 * returned, so an old start month cannot flood the book.
 */
export function dueRecurringPeriods(startMonth: string, dayOfMonth: number, today: string, endedOn: string | null = null) {
  const last = monthIndex(monthOf(today)) - (Number(today.slice(8, 10)) < dayOfMonth ? 1 : 0);
  const first = Math.max(monthIndex(startMonth), last - maxCatchUpMonths + 1);
  const periods: { period: string; occurredOn: string }[] = [];
  for (let index = first; index <= last; index += 1) {
    const period = monthFromIndex(index);
    const occurredOn = `${period}-${String(dayOfMonth).padStart(2, "0")}`;
    if (endedOn && dayNumber(occurredOn) > dayNumber(endedOn)) break;
    periods.push({ period, occurredOn });
  }
  return periods;
}
