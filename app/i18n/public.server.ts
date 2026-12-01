// Language for public (unauthenticated) pages: ?lang= wins, then the `lang` cookie, then the store default.
import { parseLocale, isLocale, type Locale } from "./locale";

const cookieName = "lang";

export function resolvePublicLocale(request: Request, storeLocale: unknown): { locale: Locale; setCookie: string | null } {
  const fallback = parseLocale(storeLocale);
  const asked = new URL(request.url).searchParams.get("lang");
  if (isLocale(asked)) {
    // Not HttpOnly on purpose: it is a harmless display preference. Path=/ so rider, tracking and statement pages share it.
    return { locale: asked, setCookie: `${cookieName}=${asked}; Path=/; Max-Age=31536000; SameSite=Lax` };
  }
  const cookie = request.headers.get("Cookie")?.split(";").map((part) => part.trim().split("=")).find(([name]) => name === cookieName)?.[1];
  return { locale: isLocale(cookie) ? cookie : fallback, setCookie: null };
}

/** Store default language for a shop. Only the language code leaves this function. */
export async function storeLocaleFor(shop: string): Promise<Locale> {
  const { default: db } = await import("../db.server");
  const row = await db.storeWorkspace.findUnique({ where: { shop }, select: { locale: true } });
  return parseLocale(row?.locale);
}

export function withLocaleCookie(headers: Record<string, string>, setCookie: string | null): Record<string, string> {
  return setCookie ? { ...headers, "Set-Cookie": setCookie } : headers;
}
