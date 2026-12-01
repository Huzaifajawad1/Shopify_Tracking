import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import db from "../db.server";
import type { ShopifyGraphqlClient } from "./channel-graphql.server";
import { classifyGraphqlErrors, classifyShopifyError, graphqlErrorEntries, shopifyErrorCodes, type ShopifyErrorClass } from "./shopify-errors";
import { courierProvider } from "./couriers/providers";
import { bucketKey, hitRateLimit, refundRateLimit, type RateLimitDecision } from "./rate-limit.server";
import { LOOKUP_LIMITS, lastStatusUpdate, normalizePkPhone, orderNameCandidates, normalizedOrderNumber } from "./tracking-lookup";
import { courierTrackingLink, renderableBrand, type BrandSettings } from "./tracking-brand";

export type LookupView = {
  trackingNumber: string; status: string; statusAt: Date; storeName: string; brand: BrandSettings;
  courierName: string | null; courierLink: string | null; timeline: { status: string; occurredAt: Date }[];
};

export type LookupOutcome =
  | { kind: "found"; views: LookupView[] }
  | { kind: "no_match" }
  | { kind: "not_shipped" }
  | { kind: "limited"; retryAfterSeconds: number }
  | { kind: "unavailable"; reason: "permission" | "temporary" };

export type LookupDeps = {
  admin?: (shop: string) => Promise<ShopifyGraphqlClient>;
  now?: () => Date;
  /** Every outcome except `limited` takes at least this long, so a miss and a wrong phone look alike. */
  minDurationMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string, detail: { shop: string; classification?: ShopifyErrorClass; codes?: string[] }) => void;
};

const slugShape = /^[A-Za-z0-9_-]{22}$/;
const timelineLimit = 20;

export const newLookupSlug = () => randomBytes(16).toString("base64url");

/** The public identifier is the merchant-enabled slug; the raw shop domain never appears in the URL. */
export async function resolveLookupShop(slug: string) {
  if (!slugShape.test(slug)) return null;
  const row = await db.trackingBrand.findFirst({ where: { lookupSlug: slug, lookupEnabled: true } });
  if (!row) return null;
  const store = await db.storeWorkspace.findUnique({ where: { shop: row.shop, uninstalledAt: null }, select: { displayName: true } });
  if (!store) return null;
  const storeName = store.displayName || row.shop;
  return { shop: row.shop, brand: renderableBrand(row, storeName), storeName };
}

const contactQuery = `#graphql
  query TrackingLookupContact($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order { id phone shippingAddress { phone } }
    }
  }
`;

type ContactResult =
  | { ok: true; phones: string[] }
  | { ok: false; reason: "permission" | "temporary"; classification: ShopifyErrorClass; codes: string[] };

const refused = (classification: ShopifyErrorClass, codes: string[]): ContactResult => ({
  ok: false, reason: classification === "permission" ? "permission" : "temporary", classification, codes,
});

/**
 * Reads phone fields for this request only. Classifies Shopify refusals so permission failures are explicit.
 * `admin.graphql` throws GraphqlQueryError for GraphQL errors, so thrown and returned failures share one classifier.
 */
export async function readOrderPhones(admin: ShopifyGraphqlClient, orderGid: string): Promise<ContactResult> {
  try {
    const response = await admin.graphql(contactQuery, { variables: { ids: [orderGid] } });
    if (response.status === 401 || response.status === 403) return refused("permission", [`HTTP_${response.status}`]);
    if (!response.ok) return refused(response.status === 429 ? "throttled" : "temporary", [`HTTP_${response.status}`]);
    const body = await response.json() as {
      data?: { nodes?: ({ phone?: string | null; shippingAddress?: { phone?: string | null } | null } | null)[] };
      errors?: { message?: string; extensions?: { code?: string } }[];
    };
    if (body.errors?.length) return refused(classifyGraphqlErrors(graphqlErrorEntries(body)), shopifyErrorCodes(body));
    const node = body.data?.nodes?.[0];
    return { ok: true, phones: [node?.phone, node?.shippingAddress?.phone].filter((p): p is string => typeof p === "string") };
  } catch (error) {
    return refused(classifyShopifyError(error), shopifyErrorCodes(error));
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Compares every candidate without stopping early. Unparseable candidates still cost a comparison. */
export function phoneMatches(supplied: string, candidates: string[]): boolean {
  const wanted = digest(supplied);
  let matched = false;
  for (const candidate of candidates.length ? candidates : [""]) {
    const normalised = normalizePkPhone(candidate);
    const equal = timingSafeEqual(wanted, digest(normalised ?? randomBytes(8).toString("hex")));
    matched = matched || (normalised !== null && equal);
  }
  return matched;
}

async function defaultAdmin(shop: string) {
  const { unauthenticated } = await import("../shopify.server");
  return (await unauthenticated.admin(shop)).admin;
}

const defaultLog = (message: string, detail: { shop: string; classification?: ShopifyErrorClass; codes?: string[] }) => console.error(message, detail);
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const shipmentLimit = 10;


/** Every non-voided shipment of the order, newest first. Never reads buyer name, phone or address. */
async function shipmentViews(shop: string, orderId: string, store: { storeName: string; brand: BrandSettings }): Promise<LookupView[]> {
  const shipments = await db.shipment.findMany({
    where: { shop, orderId, status: { not: "VOIDED" } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: shipmentLimit,
    select: { id: true, trackingNumber: true, provider: true, status: true, statusAt: true },
  });
  const { brand } = store;
  const views: LookupView[] = [];
  for (const shipment of shipments) {
    const events = await db.shipmentEvent.findMany({
      where: { shop, shipmentId: shipment.id, applied: true },
      orderBy: { occurredAt: "desc" }, take: timelineLimit, select: { status: true, occurredAt: true },
    });
    const provider = courierProvider(shipment.provider);
    const link = courierTrackingLink(provider.trackingUrl, shipment.trackingNumber)
      ?? courierTrackingLink(provider.trackingPortal, shipment.trackingNumber);
    views.push({
      trackingNumber: shipment.trackingNumber, status: shipment.status, statusAt: lastStatusUpdate(shipment.statusAt, events),
      storeName: store.storeName, brand,
      courierName: brand.showCourierName ? provider.name : null,
      courierLink: brand.showCourierName ? link : null,
      timeline: brand.showTimeline ? events.map((event) => ({ status: event.status, occurredAt: event.occurredAt })) : [],
    });
  }
  return views;
}

export type LookupInput = { slug: string; orderNumber: unknown; phone: unknown; ip: string | null };

/**
 * Public lookup. Wrong order and wrong phone return the same `no_match` after the same minimum time.
 * Nothing about the buyer is stored, returned or logged.
 */
export async function lookupByOrderNumber(input: LookupInput, deps: LookupDeps = {}): Promise<LookupOutcome> {
  const clock = deps.now ?? (() => new Date());
  const started = Date.now();
  const minMs = deps.minDurationMs ?? 1000;
  const sleep = deps.sleep ?? defaultSleep;
  const finish = async <T extends LookupOutcome>(outcome: T): Promise<T> => {
    if (outcome.kind !== "limited") {
      const wait = minMs - (Date.now() - started);
      if (wait > 0) await sleep(wait);
    }
    return outcome;
  };
  const limited = (decision: RateLimitDecision) => ({ kind: "limited" as const, retryAfterSeconds: decision.retryAfterSeconds });

  // 1. Per-IP bucket first, so scanners are throttled even against unknown slugs.
  // With no trusted IP the fallback is per published slug, so one client can only exhaust one store.
  if (!slugShape.test(input.slug)) return finish({ kind: "no_match" });
  const ipRule = input.ip ? LOOKUP_LIMITS.ip : LOOKUP_LIMITS.unknownIp;
  const ipDecision = await hitRateLimit({ scope: "lookup-ip", key: input.ip ? bucketKey("lookup-ip", input.ip) : bucketKey("lookup-ip-unknown", input.slug), ...ipRule }, clock());
  if (!ipDecision.allowed) return limited(ipDecision);

  const store = await resolveLookupShop(input.slug);
  const phone = normalizePkPhone(input.phone);
  const candidates = orderNameCandidates(input.orderNumber);
  const orderNumber = normalizedOrderNumber(input.orderNumber);
  if (!store || !phone || !candidates || !orderNumber) return finish({ kind: "no_match" });
  const { shop } = store;

  // 2. Per shop+order bucket, hit for every well-formed attempt whether or not the order exists.
  const orderKey = bucketKey("lookup-order", orderNumber, shop);
  const orderDecision = await hitRateLimit({ scope: "lookup-order", key: orderKey, shop, ...LOOKUP_LIMITS.order }, clock());
  if (!orderDecision.allowed) return limited(orderDecision);

  const order = await db.merchantOrder.findFirst({
    where: { shop, name: { in: candidates }, cancelledAt: null }, orderBy: { orderDate: "desc" },
    select: { id: true, externalId: true },
  });
  // No order means no Shopify call and no buyer data read. Known, accepted oracle: when Shopify refuses
  // phone access for this store, an existing order answers "unavailable" and a missing one "no_match".
  // Order numbers are sequential, so existence is not secret; the minimum response time covers timing.
  const gid = order && /^gid:\/\/shopify\/Order\/\d+$/.test(order.externalId) ? order.externalId : null;

  let phones: string[] = [];
  if (gid) {
    let admin: ShopifyGraphqlClient;
    try { admin = await (deps.admin ?? defaultAdmin)(shop); } catch {
      (deps.log ?? defaultLog)("Public tracking lookup could not open an admin session for this store.", { shop });
      await refundRateLimit(orderKey, clock());
      return finish({ kind: "unavailable", reason: "temporary" });
    }
    const contact = await readOrderPhones(admin, gid);
    if (!contact.ok) {
      (deps.log ?? defaultLog)(contact.reason === "permission"
        ? "Public tracking lookup refused: Shopify denied buyer phone access (protected customer data not approved or scope missing)."
        : "Public tracking lookup failed: Shopify did not return order contact data.",
      { shop, classification: contact.classification, codes: contact.codes });
      await refundRateLimit(orderKey, clock());
      return finish({ kind: "unavailable", reason: contact.reason });
    }
    phones = contact.phones;
  }
  const matched = phoneMatches(phone, phones);
  if (!order || !matched) return finish({ kind: "no_match" });

  await refundRateLimit(orderKey, clock());
  const views = await shipmentViews(shop, order.id, store);
  return finish(views.length ? { kind: "found" as const, views } : { kind: "not_shipped" as const });
}
