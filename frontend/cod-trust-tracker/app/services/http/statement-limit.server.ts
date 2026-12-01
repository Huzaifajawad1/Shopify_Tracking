import { bucketKey, hitRateLimit, type RateLimitDecision } from "../rate-limit.server";
import { clientIp } from "../tracking-lookup";
import { validToken } from "../documents/statement-share.server";

const windowMs = 15 * 60_000;
export const STATEMENT_LIMITS = {
  ip: { limit: 120, windowMs },
  unknownIp: { limit: 2000, windowMs },
  token: { limit: 120, windowMs },
} as const;

/**
 * Rate limit for the public statement link. Returns null for a malformed token (nothing is written);
 * otherwise the first refusing decision, or the last allowed one. Buckets are keyed by client IP and by a
 * token that already passed the shape check, never by raw attacker text.
 */
export async function checkStatementRate(headers: Headers, token: string, trustedHops: number, now = new Date()): Promise<RateLimitDecision | null> {
  if (!validToken(token)) return null;
  const ip = clientIp(headers, trustedHops);
  const byIp = await hitRateLimit({
    scope: "statement-share-ip", key: bucketKey("statement-share-ip", ip ?? "unknown"), ...(ip ? STATEMENT_LIMITS.ip : STATEMENT_LIMITS.unknownIp),
  }, now);
  if (!byIp.allowed) return byIp;
  return hitRateLimit({ scope: "statement-share", key: bucketKey("statement-share", token), ...STATEMENT_LIMITS.token }, now);
}
