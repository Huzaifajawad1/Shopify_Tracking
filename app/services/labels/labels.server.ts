import { collectionFor } from "../cod-amount";
import { loadBookingPreferences } from "../couriers/booking-preferences.server";
import db from "../../db.server";
import type { ShopifyGraphqlClient } from "../channel-graphql.server";
import { courierProvider } from "../couriers/providers";
import { accountSettings } from "../couriers/registry.server";
import {
  defaultLabelSettings, isLabelFormat, validateLabelSettings, parseLabelIds, LabelInputError,
  type LabelSettingsValues,
} from "./label-settings";
import { ConsigneeAccessError, fetchConsignees, type LiveConsignee } from "./consignee.server";
import type { LabelData } from "./label-types";
import { cleanLogoImage, logoDataUri } from "./logo-image";

export async function getLabelSettings(shop: string): Promise<LabelSettingsValues> {
  const [row, logo] = await Promise.all([
    db.labelSettings.findUnique({ where: { shop } }),
    db.labelLogo.findUnique({ where: { shop } }),
  ]);
  if (!row) return defaultLabelSettings;
  return {
    ...(logo ? { logoDataUri: logoDataUri(logo.contentType, logo.bytes) } : {}),
    format: isLabelFormat(row.format) ? row.format : defaultLabelSettings.format,
    showLogo: row.showLogo, logoUrl: row.logoUrl, showProductList: row.showProductList,
    showOrderNote: row.showOrderNote, showCodBig: row.showCodBig, showShipperPhone: row.showShipperPhone,
    footerText: row.footerText,
  };
}

export async function saveLabelSettings(shop: string, input: LabelSettingsValues) {
  const data = validateLabelSettings(input, Boolean(await db.labelLogo.findUnique({ where: { shop }, select: { shop: true } })));
  await db.labelSettings.upsert({ where: { shop }, create: { shop, ...data }, update: data });
  return "Label settings saved.";
}

/** Booked and handed-over shipments that can be printed, newest first. */
export function printableShipments(shop: string, accountId?: string) {
  return db.shipment.findMany({
    where: { shop, ...(accountId ? { accountId } : {}), status: { in: ["BOOKED", "DISPATCHED"] } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 200,
    select: {
      id: true, provider: true, accountId: true, trackingNumber: true, status: true, pieces: true,
      order: { select: { name: true, city: true } },
    },
  });
}

/**
 * Load everything a label needs. Consignee data is read live from Shopify and never stored. When
 * Shopify refuses, `consigneeError` explains it and labels are marked rather than printed blank.
 */
export async function loadLabelData(shop: string, admin: ShopifyGraphqlClient, rawIds: string[]) {
  const ids = parseLabelIds(rawIds.join(","));
  const shipments = await db.shipment.findMany({
    where: { shop, id: { in: ids } },
    include: {
      account: { select: { id: true, provider: true, label: true, settings: true } },
      order: { select: { name: true, externalId: true, paymentStatus: true, paymentMethod: true, paymentMethodOverride: true, totalMinor: true, outstandingMinor: true, lines: { orderBy: { id: "asc" }, take: 30, select: { title: true, quantity: true } } } },
    },
  });
  if (shipments.length !== ids.length) throw new LabelInputError("Choose shipments from this store.");
  const [profiles, settings] = await Promise.all([
    db.shipperProfile.findMany({ where: { shop } }),
    getLabelSettings(shop),
  ]);
  const defaultProfile = profiles.find((profile) => profile.isDefault) ?? null;
  let consigneeError: string | null = null;
  let live = new Map<string, LiveConsignee>();
  try {
    live = await fetchConsignees(admin, shipments.map((shipment) => shipment.order.externalId));
  } catch (error) {
    if (!(error instanceof ConsigneeAccessError)) throw error;
    consigneeError = error.message;
  }
  const byId = new Map(shipments.map((shipment) => [shipment.id, shipment]));
  const overrides = await loadBookingPreferences(db, shop, shipments.map((shipment) => shipment.orderId));
  const labels: LabelData[] = ids.map((id) => {
    const shipment = byId.get(id)!;
    const profileId = accountSettings(shipment.account.settings).shipperProfileId;
    const profile = profiles.find((candidate) => candidate.id === profileId) ?? defaultProfile;
    const consignee = live.get(shipment.order.externalId) ?? null;
    return {
      shipmentId: shipment.id,
      courierName: courierProvider(shipment.provider).name,
      trackingNumber: shipment.trackingNumber,
      orderName: shipment.order.name,
      codMinor: shipment.codMinor.toString(),
      paid: collectionFor({ ...shipment.order, codOverrideMinor: overrides.get(shipment.orderId)?.codOverrideMinor ?? null }).kind === "PAID",
      currency: shipment.currency,
      pieces: shipment.pieces,
      weightGrams: overrides.get(shipment.orderId)?.weightGrams ?? consignee?.weightGrams ?? null,
      shipper: profile && {
        name: profile.businessName, contactName: profile.contactName, phone: profile.contactPhone,
        address: profile.pickupAddress, city: profile.city,
      },
      consignee: consignee && { name: consignee.name, phone: consignee.phone, address: consignee.address, city: consignee.city },
      consigneeMissing: !consignee && !consigneeError,
      lines: shipment.order.lines.map((line) => ({ title: line.title, quantity: line.quantity })),
      note: consignee?.note ?? "",
    };
  });
  return { labels, settings, consigneeError };
}

/** Validate, strip metadata and store the shop's logo as bytes in PostgreSQL. */
export async function saveLabelLogo(shop: string, file: Uint8Array) {
  const logo = cleanLogoImage(file);
  const data = { contentType: logo.contentType, width: logo.width, height: logo.height, byteSize: logo.bytes.length, bytes: Buffer.from(logo.bytes) };
  await db.labelLogo.upsert({ where: { shop }, create: { shop, ...data }, update: data });
  return "Logo uploaded.";
}

export async function removeLabelLogo(shop: string) {
  await db.labelLogo.deleteMany({ where: { shop } });
  return "Logo removed.";
}
