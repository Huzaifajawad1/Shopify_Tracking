import { createHash, randomBytes } from "node:crypto";
import db from "../db.server";
import { courierProvider } from "./couriers/providers";
import { lastStatusUpdate } from "./tracking-lookup";
import { courierTrackingLink, renderableBrand } from "./tracking-brand";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const days = 30;

export async function issueTrackingShare(shop: string, shipmentId: string) {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + days * 86_400_000);
  const written = await db.$transaction(async (tx) => {
    const shipment = await tx.shipment.findUnique({
      where: { shop_id: { shop, id: shipmentId } }, select: { id: true, status: true },
    });
    if (!shipment || shipment.status === "VOIDED") return false;
    await tx.trackingShare.upsert({
      where: { shop_shipmentId: { shop, shipmentId } },
      create: { shop, shipmentId, digest: digest(token), expiresAt },
      update: { digest: digest(token), expiresAt, createdAt: now },
    });
    return true;
  });
  return written ? { token, expiresAt } : null;
}

const timelineLimit = 20;

/** Public view model: no buyer phone, address or name, and no internal event notes. */
export async function lookupTrackingShare(token: string, now = new Date()) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const share = await db.trackingShare.findUnique({
    where: { digest: digest(token), expiresAt: { gt: now } },
    select: {
      shop: true, shipmentId: true,
      shipment: {
        select: { trackingNumber: true, provider: true, status: true, statusAt: true },
      },
    },
  });
  if (!share || share.shipment.status === "VOIDED") return null;
  const [store, brandRow] = await Promise.all([
    db.storeWorkspace.findUnique({ where: { shop: share.shop, uninstalledAt: null }, select: { displayName: true } }),
    db.trackingBrand.findUnique({ where: { shop: share.shop } }),
  ]);
  if (!store) return null;
  const brand = renderableBrand(brandRow, store.displayName || share.shop);
  const events = await db.shipmentEvent.findMany({
    where: { shop: share.shop, shipmentId: share.shipmentId, applied: true },
    orderBy: { occurredAt: "desc" }, take: timelineLimit, select: { status: true, occurredAt: true },
  });
  const provider = courierProvider(share.shipment.provider);
  const link = courierTrackingLink(provider.trackingUrl, share.shipment.trackingNumber)
    ?? courierTrackingLink(provider.trackingPortal, share.shipment.trackingNumber);
  const { trackingNumber, status, statusAt } = share.shipment;
  return {
    shop: share.shop, trackingNumber, status, statusAt: lastStatusUpdate(statusAt, events), storeName: store.displayName, brand,
    courierName: brand.showCourierName ? provider.name : null,
    courierLink: brand.showCourierName ? link : null,
    timeline: brand.showTimeline ? events.map((event) => ({ status: event.status, occurredAt: event.occurredAt })) : [],
  };
}
