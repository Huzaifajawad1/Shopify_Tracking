// Pure helpers for the public order-number tracking lookup. No node:crypto here so routes may import it.

/** Canonical Pakistani mobile form `923XXXXXXXXX`, or null when the text is not a mobile number. */
export function normalizePkPhone(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) return null;
  let digits = value.replace(/[\s\-().]/g, "");
  if (!/^\+?\d+$/.test(digits)) return null;
  digits = digits.replace(/^\+/, "");
  if (digits.startsWith("0092")) digits = digits.slice(2);
  if (digits.startsWith("92")) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = digits.slice(1);
  return /^3\d{9}$/.test(digits) ? `92${digits}` : null;
}

/** Order names as Shopify prints them: "#1001". Returns the candidates to match, or null for junk input. */
export function orderNameCandidates(value: unknown): string[] | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().replace(/^#/, "").toUpperCase();
  if (!/^[A-Z0-9-]{1,20}$/.test(raw)) return null;
  return [`#${raw}`, raw];
}

export function normalizedOrderNumber(value: unknown): string | null {
  const candidates = orderNameCandidates(value);
  return candidates ? candidates[0] : null;
}

/**
 * The client IP from X-Forwarded-For, trusting only `trustedHops` proxies we run (the entry that many
 * hops from the right was appended by our own proxy). With no trusted hops there is no reliable source.
 */
export function clientIp(headers: Headers, trustedHops: number): string | null {
  if (!Number.isInteger(trustedHops) || trustedHops < 1) return null;
  const parts = (headers.get("x-forwarded-for") ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  const entry = parts[parts.length - trustedHops];
  return entry && entry.length <= 64 && /^[0-9A-Fa-f:.]+$/.test(entry) ? entry.toLowerCase() : null;
}

export const LOOKUP_LIMITS = {
  /** Per client IP, any outcome. Generous for a household, tight for a scanner. */
  ip: { limit: 10, windowMs: 15 * 60_000 },
  /** Shared bucket when no trustworthy IP exists. Loose so one visitor cannot lock out everyone. */
  unknownIp: { limit: 120, windowMs: 15 * 60_000 },
  /** Per shop + order number, counted per attempt and refunded on success, from any IP. */
  order: { limit: 5, windowMs: 60 * 60_000 },
} as const;

/**
 * A new shipment's statusAt starts at the order date, so an own-rider parcel booked later showed that older time.
 * The card shows the latest applied event when it is later than statusAt.
 */
export function lastStatusUpdate(statusAt: Date, events: readonly { occurredAt: Date }[]) {
  return events.reduce((latest, event) => (event.occurredAt > latest ? event.occurredAt : latest), statusAt);
}
