import db from "../../db.server";
import { LogisticsInputError } from "../logistics/inputs";
import { connectorForAccount } from "../logistics/courier-accounts.server";
import {
  applyCourierTracking, recordCourierPayment, shipmentById,
} from "../logistics/shipments.server";
import { CourierRequestError } from "./http.server";
import { enqueueCourierJob, installedShops } from "./job-queue.server";
import {
  courierProviders, effectiveTrackingIntervalMinutes, hasCapability, undocumentedRateLimitFloorMinutes, type CourierProvider,
} from "./providers";
import { getTrackingIntervalMinutes } from "./sync-settings.server";
import type { CourierConnector, CourierTrackingResult } from "./types";

const minuteMs = 60_000;
const batchSize = 50;
const defaultShipmentCap = 500;
const shopPageSize = 500;
const systemActor = "system:courier-sync";
const terminal = ["DELIVERED", "RETURNED", "VOIDED"];

function providersWith(capability: "track" | "payments") {
  return (Object.keys(courierProviders) as CourierProvider[]).filter((provider) => hasCapability(provider, capability));
}

/** Queue a tracking refresh for each shop with active shipments on a connected, verified account. */
export async function enqueueDueTrackRefreshes(now = new Date(), scope: { shops?: string[] } = {}) {
  // `scope.shops` limits the pass to those shops (tests sharing a database); the worker passes none and covers every shop.
  let queued = 0;
  let after = "";
  // Page through every shop by name so no shop is starved by a cap.
  for (;;) {
    const page = await db.shipment.findMany({
      where: {
        shop: scope.shops ? { gt: after, in: scope.shops } : { gt: after }, status: { notIn: terminal },
        account: { status: "ACTIVE", connectionStatus: "VERIFIED", provider: { in: providersWith("track") }, tokenCiphertext: { not: null } },
      },
      distinct: ["shop"], orderBy: { shop: "asc" }, select: { shop: true }, take: shopPageSize,
    });
    if (!page.length) break;
    after = page[page.length - 1].shop;
    const installed = await installedShops(page.map((row) => row.shop));
    for (const { shop } of page) {
      if (!installed.has(shop)) continue;
      // A job is due after the shop's interval, but never sooner than the shortest courier minimum.
      const minutes = Math.max(await getTrackingIntervalMinutes(shop), undocumentedRateLimitFloorMinutes);
      if (await enqueueTrackIfDue(shop, new Date(now.getTime() - minutes * minuteMs))) queued++;
    }
    if (page.length < shopPageSize) break;
  }
  return queued;
}

async function enqueueTrackIfDue(shop: string, cutoff: Date) {
  {
    const recent = await db.courierJob.findFirst({
      where: { shop, kind: "TRACK_REFRESH", OR: [{ state: { in: ["QUEUED", "RUNNING"] } }, { createdAt: { gt: cutoff } }] },
      select: { id: true },
    });
    return !recent && await enqueueCourierJob(shop, "TRACK_REFRESH", {});
  }
}

export async function enqueuePaymentRefresh(shop: string) {
  return enqueueCourierJob(shop, "PAYMENT_REFRESH", {});
}

type Deps = { connectorFor?: (account: Parameters<typeof connectorForAccount>[0]) => CourierConnector; shipmentCap?: number; now?: Date };

/** A courier that cannot find a parcel yet has no data for it: that is not a failure of the account. */
export const isNotFound = (error: unknown) =>
  error instanceof CourierRequestError && (error.status === 404 || /\bnot found\b|could not find this record/i.test(error.message));
export const isAuthFailure = (error: unknown) => error instanceof CourierRequestError && (error.status === 401 || error.status === 403);

async function trackResults(connector: CourierConnector, numbers: string[], failures: string[], label: string) {
  if (connector.trackMany) return connector.trackMany(numbers);
  const results = new Map<string, CourierTrackingResult>();
  for (const number of numbers) {
    try {
      results.set(number, await connector.track!(number));
    } catch (error) {
      // One bad consignment number must not discard the rest of the batch. Account-wide auth failures still stop it.
      if (!(error instanceof CourierRequestError) || isAuthFailure(error)) throw error;
      if (!isNotFound(error)) failures.push(`${label} ${number}: ${error.message}`);
    }
  }
  return results;
}

/** Returns the first failure message, if any, so the job row shows it. Other accounts still run. */
export async function runTrackRefresh(shop: string, deps: Deps = {}) {
  const accounts = await db.courierAccount.findMany({
    where: {
      shop, status: "ACTIVE", provider: { in: providersWith("track") }, tokenCiphertext: { not: null },
      connectionStatus: "VERIFIED",
    },
  });
  const failures: string[] = [];
  const shopMinutes = await getTrackingIntervalMinutes(shop);
  const startedAt = deps.now ?? new Date();
  for (const account of accounts) {
    // Only shipments not polled within this courier's effective interval are due.
    const dueBefore = new Date(startedAt.getTime() - effectiveTrackingIntervalMinutes(account.provider, shopMinutes) * minuteMs);
    const shipments = await db.shipment.findMany({
      where: {
        shop, accountId: account.id, status: { notIn: terminal },
        OR: [{ lastPolledAt: null }, { lastPolledAt: { lte: dueBefore } }],
      },
      orderBy: [{ lastPolledAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: deps.shipmentCap ?? defaultShipmentCap,
      select: { id: true, trackingNumber: true },
    });
    if (!shipments.length) continue;
    let connector: CourierConnector;
    try {
      connector = (deps.connectorFor ?? ((a) => connectorForAccount(a, "track")))(account);
    } catch (error) {
      if (!(error instanceof LogisticsInputError)) throw error;
      failures.push(`${account.label}: ${error.message}`);
      continue;
    }
    for (let i = 0; i < shipments.length; i += batchSize) {
      const batch = shipments.slice(i, i + batchSize);
      const occurredAt = new Date();
      // Stamp every polled shipment, success or courier error, so an unchanged poll still rotates the queue.
      await db.shipment.updateMany({ where: { shop, id: { in: batch.map((s) => s.id) } }, data: { lastPolledAt: occurredAt } });
      try {
        const results = await trackResults(connector, batch.map((s) => s.trackingNumber), failures, account.label);
        for (const row of batch) {
          const result = results.get(row.trackingNumber);
          if (!result) continue;
          try {
            await applyCourierTracking(await shipmentById(shop, row.id), systemActor, result, occurredAt);
          } catch (error) {
            if (!(error instanceof LogisticsInputError)) throw error;
            failures.push(`${row.trackingNumber}: ${error.message}`);
          }
        }
      } catch (error) {
        if (!(error instanceof CourierRequestError)) throw error;
        if (isNotFound(error)) continue;
        failures.push(`${account.label}: ${error.message}`);
        break;
      }
    }
  }
  return failures.length ? failures.slice(0, 3).join(" | ").slice(0, 500) : null;
}

export async function runPaymentRefresh(shop: string, deps: Deps = {}) {
  const failures: string[] = [];
  const shipments = await db.shipment.findMany({
    where: {
      shop, status: "DELIVERED", codMinor: { gt: 0n },
      account: { status: "ACTIVE", provider: { in: providersWith("payments") }, tokenCiphertext: { not: null } },
      OR: [{ carrierPayment: null }, { carrierPayment: { settledByProvider: false } }],
    },
    orderBy: [{ lastPaymentPolledAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: deps.shipmentCap ?? defaultShipmentCap, select: { id: true },
  });
  const skippedAccounts = new Set<string>();
  for (const row of shipments) {
    // Stamp before the call, success or failure, so a shipment that errors still rotates to the back of the queue.
    await db.shipment.updateMany({ where: { shop, id: row.id }, data: { lastPaymentPolledAt: new Date() } });
    let accountId: string | null = null;
    try {
      const shipment = await shipmentById(shop, row.id);
      accountId = shipment.account.id;
      if (skippedAccounts.has(accountId)) continue;
      const connector = (deps.connectorFor ?? ((a) => connectorForAccount(a, "payments")))(shipment.account);
      await recordCourierPayment(shipment, connector);
    } catch (error) {
      if (!(error instanceof LogisticsInputError || error instanceof CourierRequestError)) throw error;
      // The courier has no payment record for this parcel yet.
      if (isNotFound(error)) continue;
      failures.push(error.message);
      if (error instanceof CourierRequestError && accountId) {
        // Skip only this courier account for the rest of the run; the other accounts still refresh.
        skippedAccounts.add(accountId);
        if (isAuthFailure(error)) {
          // Record the failure on the account so the owner sees it and booking stays off until it is checked again.
          await db.courierAccount.updateMany({
            where: { id: accountId, shop }, data: { connectionStatus: "ERROR", lastCheckedAt: new Date(), lastError: error.message.slice(0, 300), directBookingEnabled: false },
          });
        }
      }
    }
  }
  return failures.length ? failures.slice(0, 3).join(" | ").slice(0, 500) : null;
}
