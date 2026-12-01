// Locale for a signed-in staff user: their own saved choice, else the store default.
import db from "../db.server";
import { parseLocale, type Locale } from "./locale";

export async function readStaffLocale(shop: string, actorId: string): Promise<{ locale: Locale; storeLocale: Locale }> {
  const [workspace, preference] = await Promise.all([
    db.storeWorkspace.findUnique({ where: { shop }, select: { locale: true } }),
    db.staffLocalePreference.findUnique({ where: { shop_userId: { shop, userId: actorId } }, select: { locale: true } }),
  ]);
  const storeLocale = parseLocale(workspace?.locale);
  return { storeLocale, locale: preference ? parseLocale(preference.locale, storeLocale) : storeLocale };
}

export async function saveStaffLocale(shop: string, actorId: string, locale: Locale) {
  await db.staffLocalePreference.upsert({
    where: { shop_userId: { shop, userId: actorId } },
    create: { shop, userId: actorId, locale },
    update: { locale },
  });
}

/** `null` clears the personal choice so the user follows the store default again. */
export async function clearStaffLocale(shop: string, actorId: string) {
  await db.staffLocalePreference.deleteMany({ where: { shop, userId: actorId } });
}

export async function saveStoreLocale(shop: string, locale: Locale) {
  await db.storeWorkspace.update({ where: { shop }, data: { locale } });
}
