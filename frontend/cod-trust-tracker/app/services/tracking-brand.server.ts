import db from "../db.server";
import { renderableBrand, validateBrand, type BrandInput, type BrandSettings } from "./tracking-brand";

export async function readTrackingBrand(shop: string): Promise<BrandSettings | null> {
  const row = await db.trackingBrand.findUnique({ where: { shop } });
  if (!row) return null;
  const { displayName, logoUrl, primaryColor, supportWhatsapp, supportEmail, message, showCourierName, showTimeline, upsellUrl } = row;
  return { displayName, logoUrl, primaryColor, supportWhatsapp, supportEmail, message, showCourierName, showTimeline, upsellUrl };
}

/** Brand for the public page: stored values are re-validated, defaults apply on any problem. */
export async function readPublicBrand(shop: string, storeName: string) {
  return renderableBrand(await readTrackingBrand(shop), storeName);
}

export async function saveTrackingBrand(shop: string, input: BrandInput) {
  const result = validateBrand(input);
  if (!result.ok) return result;
  await db.trackingBrand.upsert({ where: { shop }, create: { shop, ...result.brand }, update: result.brand });
  return result;
}

export async function readLookupSettings(shop: string) {
  const row = await db.trackingBrand.findUnique({ where: { shop }, select: { lookupEnabled: true, lookupSlug: true } });
  return { enabled: row?.lookupEnabled ?? false, slug: row?.lookupSlug ?? null };
}

/** Turns the public order-number lookup on or off. A new random slug is issued on first enable or on rotate. */
export async function setLookupEnabled(shop: string, enabled: boolean, rotate = false) {
  const { newLookupSlug } = await import("./tracking-lookup.server");
  const workspace = await db.storeWorkspace.findUnique({ where: { shop }, select: { displayName: true } });
  const existing = await db.trackingBrand.findUnique({ where: { shop }, select: { lookupSlug: true } });
  const slug = enabled && (rotate || !existing?.lookupSlug) ? newLookupSlug() : existing?.lookupSlug ?? null;
  const fields = { lookupEnabled: enabled, lookupSlug: slug };
  await db.trackingBrand.upsert({
    where: { shop }, update: fields,
    create: { shop, displayName: (workspace?.displayName || shop).slice(0, 80), ...fields },
  });
  return { enabled, slug };
}
