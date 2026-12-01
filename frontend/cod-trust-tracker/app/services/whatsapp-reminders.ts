import { formatMinor } from "./ledger/ledger";

/**
 * Pure rules for WhatsApp Cloud API payment reminders.
 * Graph API references (checked 1 December 2026):
 * - Template messages: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview
 *   (POST /{phone-number-id}/messages, type "template", components[{type:"body", parameters:[{type:"text"}]}]).
 * - Error codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 * - Status webhooks (sent, delivered, read, failed; errors on failed): https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/payload-examples
 */

export const DEFAULT_INTERVAL_HOURS = 72;
export const MIN_INTERVAL_HOURS = 24;
export const MAX_INTERVAL_HOURS = 720;
export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 9;

const karachiShift = 5 * 3_600_000;

export function karachiParts(now = new Date()) {
  const local = new Date(now.getTime() + karachiShift);
  const day = local.toISOString().slice(0, 10);
  return {
    day,
    hour: local.getUTCHours(),
    // Monday = 0 ... Sunday = 6
    weekday: (local.getUTCDay() + 6) % 7,
    dayOfMonth: local.getUTCDate(),
    month: day.slice(0, 7),
  };
}

/** 21:00 to 09:00 Asia/Karachi. Scheduled sends wait. */
export function inQuietHours(now = new Date()) {
  const { hour } = karachiParts(now);
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

export type ReminderTrigger = "MANUAL" | "BULK" | "SCHEDULED";
export type ReminderSchedule = "OFF" | "WEEKLY" | "MONTHLY";

export function weekStart(now = new Date()) {
  const { day, weekday } = karachiParts(now);
  return new Date(Date.parse(`${day}T00:00:00Z`) - weekday * 86_400_000).toISOString().slice(0, 10);
}

/** The idempotency window a send belongs to. A party gets at most one send per (shop, party, key). */
export function windowKey(kind: ReminderTrigger | "WEEKLY" | "MONTHLY", now = new Date()) {
  if (kind === "WEEKLY") return `week:${weekStart(now)}`;
  if (kind === "MONTHLY") return `month:${karachiParts(now).month}`;
  return `${kind === "BULK" ? "bulk" : "manual"}:${karachiParts(now).day}`;
}

/** Whether today is on or after the configured day inside the current window. */
export function scheduleDue(schedule: ReminderSchedule, scheduleDay: number, now = new Date()) {
  const parts = karachiParts(now);
  if (schedule === "WEEKLY") return parts.weekday >= scheduleDay;
  if (schedule === "MONTHLY") return parts.dayOfMonth >= scheduleDay;
  return false;
}

export function intervalAllowed(lastSentAt: Date | null, intervalHours: number, now = new Date()) {
  return !lastSentAt || now.getTime() - lastSentAt.getTime() >= Math.max(intervalHours, MIN_INTERVAL_HOURS) * 3_600_000;
}

export function cleanInterval(value: unknown) {
  const hours = Number(value);
  return Number.isInteger(hours) && hours >= MIN_INTERVAL_HOURS && hours <= MAX_INTERVAL_HOURS ? hours : null;
}

export function validReminderTemplate(templateName: string, language: string) {
  return /^[a-z\d_]{1,100}$/.test(templateName) && /^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(language);
}

export function cleanStatementLink(value: string) {
  const text = value.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password && text.length <= 300 ? url.toString() : null;
  } catch {
    return null;
  }
}

// Template text parameters cannot hold newlines, tabs or runs of four spaces.
const param = (value: string, max: number) => value.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, max) || "-";

/**
 * Body variables in order: {{1}} party name, {{2}} amount due in PKR, {{3}} store name, optional {{4}} statement link.
 */
export function reminderComponents(input: { partyName: string; amountMinor: bigint; storeName: string; statementLink?: string | null }) {
  const parameters = [
    param(input.partyName, 60), `PKR ${formatMinor(input.amountMinor)}`, param(input.storeName, 60),
    ...(input.statementLink ? [input.statementLink] : []),
  ].map((text) => ({ type: "text", text }));
  return [{ type: "body", parameters }];
}

export type FailureReason =
  | "TEMPLATE_NOT_APPROVED" | "NUMBER_INVALID" | "WINDOW_24H" | "RATE_LIMIT" | "PERMISSION" | "TEMPLATE_PARAMETERS" | "OTHER";

export const failureText: Record<FailureReason, string> = {
  TEMPLATE_NOT_APPROVED: "The template is not approved, does not exist in this language, or is paused. Check its name, language and status in WhatsApp Manager.",
  NUMBER_INVALID: "WhatsApp could not deliver to this number. It may not be on WhatsApp or may be mistyped.",
  WINDOW_24H: "The 24-hour customer service window is closed, so only an approved template can be sent.",
  RATE_LIMIT: "WhatsApp rate limit reached. Try again later.",
  PERMISSION: "The access token is expired or lacks permission. Reconnect WhatsApp with a valid token.",
  TEMPLATE_PARAMETERS: "The template variables do not match the approved template. Check the number of variables.",
  OTHER: "WhatsApp did not accept the message.",
};

/** Maps a Graph API error code (and HTTP status when no code is present) to a reason shown to the merchant. */
export function classifyFailure(code: number | null, httpStatus: number | null = null): FailureReason {
  if (code === 132001 || code === 132015 || code === 132016 || code === 132007) return "TEMPLATE_NOT_APPROVED";
  if (code === 132000 || code === 132005 || code === 132012) return "TEMPLATE_PARAMETERS";
  if (code === 131026 || code === 131030 || code === 131021 || code === 1013) return "NUMBER_INVALID";
  if (code === 131047) return "WINDOW_24H";
  if (code === 130429 || code === 131056 || code === 80007 || code === 4 || code === 80004 || httpStatus === 429) return "RATE_LIMIT";
  if (code === 10 || code === 190 || (code !== null && code >= 200 && code <= 299) || httpStatus === 401 || httpStatus === 403) return "PERMISSION";
  if (httpStatus === 404) return "TEMPLATE_NOT_APPROVED";
  return "OTHER";
}

const optOutPhrases = new Set([
  "stop", "stop all", "unsubscribe", "opt out", "optout", "cancel", "band karo", "band kro", "band kardo", "band kar do",
  "mat bhejo", "mat bhejein", "message band karo", "messages band karo", "reminder band karo", "bnd karo",
]);

/** Exact-phrase match only, so a normal sentence containing "stop" is not treated as an opt-out. */
export function isOptOutText(text: string) {
  const normalized = text.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  return optOutPhrases.has(normalized);
}

export const statusRank: Record<string, number> = { SENDING: 0, SUBMITTED: 1, SENT: 2, DELIVERED: 3, READ: 4 };
export const webhookStatusMap = { sent: "SENT", delivered: "DELIVERED", read: "READ" } as const;
