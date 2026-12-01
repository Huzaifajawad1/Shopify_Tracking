import type { Prisma } from "@prisma/client";
import db from "../../db.server";
import { adminGraphql, type ShopifyGraphqlClient } from "../channel-graphql.server";
import { codOverrideCeiling, collectionFor, isFullyPaid } from "../cod-amount";
import { classifyShopifyError, logShopifyFailure, protectedDataMessage } from "../shopify-errors";
import { isShopifyOrderGid } from "../shopify-event";
import { LogisticsInputError } from "../logistics/inputs";
import { writeOrdersMessage } from "./booking-edit-messages";

type Client = Pick<Prisma.TransactionClient, "bookingPreference">;

export const codOverrideReasons = ["PAID_OUTSIDE_SHOPIFY", "MERCHANT_ADJUSTMENT"] as const;
export type CodOverrideReason = (typeof codOverrideReasons)[number];

export type BookingPreferenceValues = {
  weightGrams: number | null; pieces: number | null; serviceType: string | null;
  codOverrideMinor: bigint | null; codOverrideReason: string | null;
};

/** Preferences for the given orders in this shop. Orders without a row are absent from the map. */
export async function loadBookingPreferences(client: Client, shop: string, orderIds: string[]) {
  if (!orderIds.length) return new Map<string, BookingPreferenceValues>();
  const rows = await client.bookingPreference.findMany({
    where: { shop, orderId: { in: orderIds } },
    select: { orderId: true, weightGrams: true, pieces: true, serviceType: true, codOverrideMinor: true, codOverrideReason: true },
  });
  return new Map(rows.map(({ orderId, ...values }) => [orderId, values]));
}

/** Adds codOverrideMinor to each order so cod-amount (the one collection rule) can honour it. */
export async function withCodOverrides<T extends { id: string }>(client: Client, shop: string, orders: T[]) {
  const prefs = await loadBookingPreferences(client, shop, orders.map((order) => order.id));
  return orders.map((order) => ({ ...order, codOverrideMinor: prefs.get(order.id)?.codOverrideMinor ?? null }));
}

/**
 * A COD override was set against an earlier version of the order. When the order's total, outstanding amount or payment
 * changes, the override no longer means what the merchant chose, so clear it and leave an audit row.
 */
export async function clearStaleCodOverride(tx: Pick<Prisma.TransactionClient, "bookingPreference" | "bookingEditAudit">, shop: string, orderId: string) {
  const preference = await tx.bookingPreference.findUnique({ where: { shop_orderId: { shop, orderId } }, select: { codOverrideMinor: true, codOverrideReason: true } });
  if (!preference || preference.codOverrideMinor === null) return false;
  await tx.bookingPreference.updateMany({ where: { shop, orderId }, data: { codOverrideMinor: null, codOverrideReason: null } });
  await tx.bookingEditAudit.create({
    data: { shop, orderId, field: "codOverrideMinor", oldValue: money(preference.codOverrideMinor), newValue: null, reason: "override cleared: order changed", actorId: "system:order-sync" },
  });
  return true;
}

export function rupeesToMinor(text: string) {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) throw new LogisticsInputError("Enter the COD amount in rupees, for example 1250 or 1250.99.");
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0");
}

const orderQuery = `#graphql
  query BookingEditOrder($id: ID!) {
    order(id: $id) {
      cancelledAt
      shippingAddress {
        firstName lastName company address1 address2 city zip provinceCode countryCodeV2 phone
      }
    }
  }
`;

// https://shopify.dev/docs/api/admin-graphql/2026-01/mutations/orderUpdate (needs write_orders)
const orderUpdateMutation = `#graphql
  mutation BookingEditOrderUpdate($input: OrderInput!) {
    orderUpdate(input: $input) {
      order { id }
      userErrors { field message }
    }
  }
`;

type Address = {
  firstName: string | null; lastName: string | null; company: string | null; address1: string | null; address2: string | null;
  city: string | null; zip: string | null; provinceCode: string | null; countryCodeV2: string | null; phone: string | null;
};

export type BuyerFields = { name: string; phone: string; address1: string; address2: string; city: string };

function joinName(address: Address) {
  return [address.firstName, address.lastName].filter(Boolean).join(" ").trim();
}

function splitName(name: string) {
  const [first, ...rest] = name.trim().split(/\s+/);
  return { firstName: first ?? "", lastName: rest.join(" ") };
}

async function readAddress(admin: ShopifyGraphqlClient, externalId: string) {
  if (!isShopifyOrderGid(externalId)) throw new LogisticsInputError("This order is not linked to a Shopify order.");
  try {
    const result = await adminGraphql<{ order: { cancelledAt: string | null; shippingAddress: Address | null } | null }>(admin, orderQuery, { id: externalId });
    if (!result.order || result.order.cancelledAt) throw new LogisticsInputError("The Shopify order is unavailable or was cancelled.");
    return result.order.shippingAddress;
  } catch (error) {
    if (error instanceof LogisticsInputError) throw error;
    logShopifyFailure("Booking edit could not read the Shopify order.", error);
    throw new LogisticsInputError(classifyShopifyError(error) === "permission"
      ? protectedDataMessage : "Shopify could not return the shipping details right now. Try again.");
  }
}

function toBuyerFields(address: Address | null): BuyerFields {
  return {
    name: address ? joinName(address) : "", phone: address?.phone ?? "", address1: address?.address1 ?? "",
    address2: address?.address2 ?? "", city: address?.city ?? "",
  };
}

/** Everything the edit form shows. Buyer fields are read from Shopify for this response only. */
export async function readBookingEdit(shop: string, orderId: string, admin: ShopifyGraphqlClient) {
  const order = await db.merchantOrder.findFirst({
    where: { shop, id: orderId },
    select: {
      id: true, name: true, externalId: true, readiness: true, currency: true, totalMinor: true, outstandingMinor: true,
      paymentMethod: true, paymentMethodOverride: true, paymentStatus: true, cancelledAt: true,
    },
  });
  if (!order) throw new LogisticsInputError("Choose an order from this store.");
  const [prefs, buyer] = await Promise.all([
    loadBookingPreferences(db, shop, [order.id]), readAddress(admin, order.externalId).then(toBuyerFields),
  ]);
  const preference = prefs.get(order.id) ?? null;
  const merged = { ...order, codOverrideMinor: null };
  const collection = collectionFor(merged);
  return {
    order, buyer, preference,
    defaultCodMinor: collection.kind === "COLLECT" ? collection.amountMinor : 0n,
    canOverrideCod: !isFullyPaid(order.paymentStatus) && collection.kind === "COLLECT",
    codCeilingMinor: codOverrideCeiling(order),
  };
}

export type BookingEditInput = {
  buyer?: Partial<BuyerFields>;
  weightGrams?: string; pieces?: string; serviceType?: string;
  /** Rupees. Empty clears the override. */
  codRupees?: string;
  codReason?: string;
};

export type BookingEditDeps = { admin: ShopifyGraphqlClient; writeOrdersGranted: boolean };

export type BookingEditResult = { message: string; buyerChanged: boolean };

const money = (minor: bigint | null) => (minor === null ? null : minor.toString());

function intField(text: string | undefined, label: string, max: number) {
  const value = (text ?? "").trim();
  if (!value) return null;
  if (!/^\d{1,7}$/.test(value) || Number(value) < 1 || Number(value) > max) {
    throw new LogisticsInputError(`Enter ${label} from 1 to ${max}.`);
  }
  return Number(value);
}

/**
 * Saves a pre-booking edit. Buyer fields go to Shopify only (orderUpdate); non-buyer fields go to BookingPreference.
 * Shopify is written first so a refused write leaves nothing half-saved locally.
 */
export async function saveBookingEdit(
  shop: string, actorId: string, orderId: string, input: BookingEditInput, deps: BookingEditDeps,
): Promise<BookingEditResult> {
  const order = await db.merchantOrder.findFirst({
    where: { shop, id: orderId },
    select: {
      id: true, name: true, externalId: true, readiness: true, totalMinor: true, outstandingMinor: true,
      paymentMethod: true, paymentMethodOverride: true, paymentStatus: true, cancelledAt: true, city: true,
    },
  });
  if (!order || order.cancelledAt) throw new LogisticsInputError("Choose an active order from this store.");
  if (order.readiness !== "READY") throw new LogisticsInputError("Only orders marked ready can be edited before booking.");

  const weightGrams = intField(input.weightGrams, "a weight in grams", 999_999);
  const pieces = intField(input.pieces, "a piece count", 100);
  const serviceType = (input.serviceType ?? "").trim() || null;
  if (serviceType && serviceType.length > 40) throw new LogisticsInputError("Enter a service type of at most 40 characters.");

  const prior = (await loadBookingPreferences(db, shop, [order.id])).get(order.id) ?? null;

  let codOverrideMinor: bigint | null = null;
  let codReason: string | null = null;
  if ((input.codRupees ?? "").trim()) {
    codOverrideMinor = rupeesToMinor(input.codRupees ?? "");
    const base = { ...order, codOverrideMinor: null };
    if (isFullyPaid(order.paymentStatus) || collectionFor(base).kind !== "COLLECT") {
      throw new LogisticsInputError("A COD amount can only be set on an unpaid COD order.");
    }
    if (codOverrideMinor > codOverrideCeiling(order)) {
      throw new LogisticsInputError("The COD amount cannot be more than the order still owes.");
    }
    codReason = codOverrideReasons.find((reason) => reason === input.codReason) ?? null;
    if (codOverrideMinor === 0n) {
      if (codReason !== "PAID_OUTSIDE_SHOPIFY") {
        throw new LogisticsInputError("To collect nothing on an unpaid order, confirm that it was paid outside Shopify.");
      }
    } else {
      codReason = codReason ?? "MERCHANT_ADJUSTMENT";
    }
  }

  // Buyer fields: compare with Shopify now; write only a real change.
  let buyerChanged = false;
  const requested = input.buyer;
  if (requested && Object.values(requested).some((value) => value !== undefined)) {
    const current = await readAddress(deps.admin, order.externalId);
    const before = toBuyerFields(current);
    const next: BuyerFields = {
      name: (requested.name ?? before.name).trim(), phone: (requested.phone ?? before.phone).trim(),
      address1: (requested.address1 ?? before.address1).trim(), address2: (requested.address2 ?? before.address2).trim(),
      city: (requested.city ?? before.city).trim(),
    };
    if (!next.name || !next.phone || !next.address1 || !next.city) {
      throw new LogisticsInputError("The consignee needs a name, phone, address and city.");
    }
    if (Object.values(next).some((value) => value.length > 255)) throw new LogisticsInputError("Each buyer field must be at most 255 characters.");
    buyerChanged = (Object.keys(next) as (keyof BuyerFields)[]).some((key) => next[key] !== before[key]);
    if (buyerChanged) {
      if (!deps.writeOrdersGranted) throw new LogisticsInputError(writeOrdersMessage);
      const { firstName, lastName } = splitName(next.name);
      // Send the whole address: Shopify does not document that omitted fields are kept.
      const shippingAddress = {
        firstName, lastName, company: current?.company ?? "", address1: next.address1, address2: next.address2, city: next.city,
        zip: current?.zip ?? "", provinceCode: current?.provinceCode ?? undefined,
        countryCode: current?.countryCodeV2 ?? "PK", phone: next.phone,
      };
      try {
        const result = await adminGraphql<{ orderUpdate: { userErrors: { message: string }[] } }>(
          deps.admin, orderUpdateMutation, { input: { id: order.externalId, shippingAddress } },
        );
        if (result.orderUpdate.userErrors.length) throw new LogisticsInputError("Shopify did not accept the new shipping address.");
      } catch (error) {
        if (error instanceof LogisticsInputError) throw error;
        logShopifyFailure("Booking edit could not update the Shopify order.", error);
        throw new LogisticsInputError(classifyShopifyError(error) === "permission"
          ? writeOrdersMessage : "Shopify could not save the address right now. Try again.");
      }
    }
  }

  const audits: Prisma.BookingEditAuditCreateManyInput[] = [];
  const track = (field: string, oldValue: string | null, newValue: string | null, reason?: string | null) => {
    if (oldValue !== newValue) audits.push({ shop, orderId: order.id, field, oldValue, newValue, reason: reason ?? null, actorId });
  };
  track("weightGrams", prior?.weightGrams?.toString() ?? null, weightGrams?.toString() ?? null);
  track("pieces", prior?.pieces?.toString() ?? null, pieces?.toString() ?? null);
  track("serviceType", prior?.serviceType ?? null, serviceType);
  track("codOverrideMinor", money(prior?.codOverrideMinor ?? null), money(codOverrideMinor), codReason);
  // Buyer fields are audited by name only. Their values live in Shopify.
  if (buyerChanged) audits.push({ shop, orderId: order.id, field: "shippingAddress", oldValue: null, newValue: null, reason: "EDITED_IN_SHOPIFY", actorId });

  await db.$transaction(async (tx) => {
    const data = { weightGrams, pieces, serviceType, codOverrideMinor, codOverrideReason: codReason, updatedBy: actorId };
    await tx.bookingPreference.upsert({
      where: { shop_orderId: { shop, orderId: order.id } }, create: { shop, orderId: order.id, ...data }, update: data,
    });
    if (audits.length) await tx.bookingEditAudit.createMany({ data: audits });
    if (buyerChanged) {
      // The order's buyer details changed in Shopify, so it goes back to review. Sync keeps the city column current.
      await tx.merchantOrder.updateMany({
        where: { shop, id: order.id, readiness: "READY" },
        data: { readiness: "REVIEW", city: requested?.city?.trim() || order.city },
      });
      await tx.orderReviewEvent.create({ data: { shop, orderId: order.id, actorId, previous: "READY", next: "REVIEW:BUYER_EDIT" } });
    }
  });
  return {
    buyerChanged,
    message: buyerChanged
      ? "Saved. The shipping address was updated in Shopify and the order is back in review. Mark it ready again to book."
      : "Booking details saved for this order.",
  };
}

export function listBookingEditAudit(shop: string, orderId: string) {
  return db.bookingEditAudit.findMany({
    where: { shop, orderId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20,
    select: { id: true, field: true, oldValue: true, newValue: true, reason: true, actorId: true, createdAt: true },
  });
}

// ---- Fulfilment settings per courier account ----

export type FulfilmentSetting = { fulfilMode: "ALL" | "MANUAL"; notifyCustomer: boolean };
export const defaultFulfilmentSetting: FulfilmentSetting = { fulfilMode: "ALL", notifyCustomer: true };

export async function getFulfilmentSetting(shop: string, accountId: string): Promise<FulfilmentSetting> {
  const row = await db.accountFulfilmentSetting.findUnique({ where: { shop_accountId: { shop, accountId } } });
  return row ? { fulfilMode: row.fulfilMode === "MANUAL" ? "MANUAL" : "ALL", notifyCustomer: row.notifyCustomer } : defaultFulfilmentSetting;
}

export async function saveFulfilmentSetting(shop: string, actorId: string, accountId: string, input: { fulfilMode: string; notifyCustomer: boolean }) {
  const account = await db.courierAccount.findFirst({ where: { shop, id: accountId }, select: { id: true } });
  if (!account) throw new LogisticsInputError("Choose an account from this store.");
  if (input.fulfilMode !== "ALL" && input.fulfilMode !== "MANUAL") throw new LogisticsInputError("Choose how orders are fulfilled.");
  const data = { fulfilMode: input.fulfilMode, notifyCustomer: input.notifyCustomer, updatedBy: actorId };
  await db.accountFulfilmentSetting.upsert({
    where: { shop_accountId: { shop, accountId } }, create: { shop, accountId, ...data }, update: data,
  });
  return "Fulfilment settings saved.";
}
