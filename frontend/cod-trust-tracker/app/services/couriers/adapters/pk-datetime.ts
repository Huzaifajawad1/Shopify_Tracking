/**
 * Tolerant parser for courier timestamps that carry no timezone. Pakistan Standard Time (+05:00)
 * is assumed. Accepts `YYYY-MM-DD[ T]HH:mm[:ss]`, `DD/MM/YYYY` or `DD-MM-YYYY` with an optional
 * time (24-hour or 12-hour with AM/PM). Returns null when the text matches none of these, so a
 * caller can skip the event instead of recording a wrong time.
 */
export function parsePakistanDateTime(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  let year: number, month: number, day: number, rest: string;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(.*))?$/.exec(text);
  if (match) {
    [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    rest = match[4] ?? "";
  } else if ((match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[T\s]+(.*))?$/.exec(text))) {
    [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
    rest = match[4] ?? "";
  } else {
    return null;
  }
  let hour = 0, minute = 0, second = 0;
  if (rest) {
    const time = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(AM|PM)?$/i.exec(rest.trim());
    if (!time) return null;
    hour = Number(time[1]);
    minute = Number(time[2]);
    second = Number(time[3] ?? 0);
    const meridiem = time[4]?.toUpperCase();
    if (meridiem) {
      if (hour < 1 || hour > 12) return null;
      hour = (hour % 12) + (meridiem === "PM" ? 12 : 0);
    }
  }
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(Date.UTC(year, month - 1, day, hour - 5, minute, second));
  const local = new Date(date.getTime() + 5 * 3_600_000);
  if (local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day) return null;
  return date;
}

/** Courier-supplied failure text may echo buyer details. Mask long digit runs and cap the length. */
export function safeCourierMessage(value: unknown, max = 160): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\d{6,}/g, "***").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

/** Normalizes Pakistani mobile numbers to 03xxxxxxxxx. Returns null when it is not a mobile number. */
export function pakistanMobile(value: string): string | null {
  let digits = value.replace(/[^\d]/g, "");
  if (digits.startsWith("0092")) digits = digits.slice(4);
  else if (digits.startsWith("92") && digits.length === 12) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith("3")) digits = `0${digits}`;
  return /^03\d{9}$/.test(digits) ? digits : null;
}
