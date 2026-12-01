import type { CourierAccount } from "@prisma/client";
import db from "../../../db.server";
import { LogisticsInputError } from "../../logistics/inputs";
import { CourierRequestError } from "../http.server";
import { installedShops } from "../job-queue.server";
import { courierProvider, hasCapability } from "../providers";
import { connectorFor } from "../registry.server";
import type { CourierConnector } from "../types";
import { enqueueAutomationJob } from "./jobs.server";
import { matchCity, normalizeCity, toMatchable, type CityMatch, type MatchableCity } from "./city-match";
import { writeBookingLog } from "./log.server";

const maxCities = 5000;
const maxAgeMs = 24 * 60 * 60_000;

type AccountRef = CourierAccount;

export async function loadCityList(shop: string, accountId: string): Promise<MatchableCity[]> {
  const rows = await db.courierCityCache.findMany({
    where: { shop, accountId }, select: { cityCode: true, cityName: true, normalized: true }, take: maxCities,
  });
  return rows.map((row) => ({ code: row.cityCode, name: row.cityName, normalized: row.normalized }));
}

export async function loadAliases(shop: string, accountId: string) {
  const rows = await db.courierCityAlias.findMany({ where: { shop, accountId }, select: { fromNormalized: true, cityCode: true } });
  return new Map(rows.map((row) => [row.fromNormalized, row.cityCode]));
}

export type DestinationCity =
  | { status: "no-list" }
  | { status: "matched"; city: { code?: string; name: string }; kind: string }
  | { status: "unmatched"; message: string };

/**
 * Resolve the courier city for a booking. An account with no cached city list keeps the Shopify city,
 * because nothing can be checked. With a list, a city that does not match fails the attempt before the courier call.
 */
export async function resolveDestinationCity(shop: string, accountId: string, rawCity: string): Promise<DestinationCity> {
  const cities = await loadCityList(shop, accountId);
  if (!cities.length) return { status: "no-list" };
  const result = matchCity(rawCity, cities, await loadAliases(shop, accountId));
  if (result.status === "matched") {
    const { city } = result;
    return { status: "matched", kind: result.kind, city: { ...(city.code !== city.name ? { code: city.code } : {}), name: city.name } };
  }
  const shown = rawCity.trim().slice(0, 60);
  return {
    status: "unmatched",
    message: result.reason === "ambiguous"
      ? `The city "${shown}" matches more than one courier city. Map this city in City mapping.`
      : `The city "${shown}" is not in the courier's city list. Map this city in City mapping.`,
  };
}

export type CityRefreshDeps = { connectorFor?: (account: AccountRef) => CourierConnector };

/** Replace one account's cached city list from the courier. A failed or empty call keeps the previous list. */
export async function refreshAccountCities(shop: string, accountId: string, deps: CityRefreshDeps = {}) {
  const account = await db.courierAccount.findFirst({ where: { shop, id: accountId, status: "ACTIVE" } });
  if (!account) throw new LogisticsInputError("Choose an active courier account from this store.");
  if (!hasCapability(account.provider, "cities")) throw new LogisticsInputError(`${courierProvider(account.provider).name} does not publish a city list.`);
  const connector = (deps.connectorFor ?? ((a) => connectorFor(a)))(account);
  if (!connector.cities) throw new LogisticsInputError("This courier connector cannot list cities.");
  const fetched = await connector.cities();
  const byCode = new Map<string, MatchableCity>();
  for (const entry of fetched) {
    const city = toMatchable(entry);
    if (city && city.code.length <= 120 && !byCode.has(city.code)) byCode.set(city.code, city);
    if (byCode.size >= maxCities) break;
  }
  if (!byCode.size) throw new LogisticsInputError("The courier returned no cities. The previous list was kept.");
  const fetchedAt = new Date();
  await db.$transaction([
    db.courierCityCache.deleteMany({ where: { shop, accountId } }),
    db.courierCityCache.createMany({
      data: [...byCode.values()].map((city) => ({
        shop, accountId, cityCode: city.code, cityName: city.name.slice(0, 120), normalized: city.normalized, fetchedAt,
      })),
    }),
  ]);
  return byCode.size;
}

/** CITY_REFRESH job: every active city-capable account of the shop. Returns the first failures for the job row. */
export async function runCityRefresh(shop: string, deps: CityRefreshDeps = {}) {
  const accounts = await db.courierAccount.findMany({ where: { shop, status: "ACTIVE", tokenCiphertext: { not: null } } });
  const failures: string[] = [];
  for (const account of accounts.filter((entry) => hasCapability(entry.provider, "cities"))) {
    try {
      const count = await refreshAccountCities(shop, account.id, deps);
      await writeBookingLog({ shop, kind: "CITY_REFRESH", outcome: "OK", accountId: account.id, message: `Cached ${count} courier cities for ${account.label}.` });
    } catch (error) {
      if (!(error instanceof LogisticsInputError || error instanceof CourierRequestError)) throw error;
      failures.push(`${account.label}: ${error.message}`);
      await writeBookingLog({ shop, kind: "CITY_REFRESH", outcome: "FAILED", accountId: account.id, message: `${account.label}: ${error.message}` });
    }
  }
  return failures.length ? failures.slice(0, 3).join(" | ").slice(0, 500) : null;
}

export function requestCityRefresh(shop: string) {
  return enqueueAutomationJob(shop, "CITY_REFRESH");
}

let lastCityCheck = 0;

/** Queue a refresh for shops whose book-capable accounts have no city list or one older than a day. */
export async function enqueueDueCityRefreshes(now = new Date(), scope: { shops?: string[] } = {}) {
  // `scope.shops` limits the pass to those shops (tests sharing a database); the worker passes none and covers every shop.
  if (now.getTime() - lastCityCheck < 30 * 60_000) return 0;
  lastCityCheck = now.getTime();
  let queued = 0;
  const done = new Set<string>();
  let after = "";
  for (;;) {
    const accounts = await db.courierAccount.findMany({
      where: { id: { gt: after }, status: "ACTIVE", tokenCiphertext: { not: null }, directBookingEnabled: true, ...(scope.shops ? { shop: { in: scope.shops } } : {}) },
      orderBy: { id: "asc" }, select: { id: true, shop: true, provider: true }, take: 1000,
    });
    if (!accounts.length) break;
    after = accounts[accounts.length - 1].id;
    const installed = await installedShops([...new Set(accounts.map((account) => account.shop))]);
    queued += await enqueueCityPage(accounts.filter((a) => installed.has(a.shop) && hasCapability(a.provider, "cities")), done, now);
    if (accounts.length < 1000) break;
  }
  return queued;
}

async function enqueueCityPage(candidates: { id: string; shop: string }[], done: Set<string>, now: Date) {
  let queued = 0;
  for (const account of candidates) {
    if (done.has(account.shop)) continue;
    const newest = await db.courierCityCache.findFirst({
      where: { shop: account.shop, accountId: account.id }, orderBy: { fetchedAt: "desc" }, select: { fetchedAt: true },
    });
    if (!newest || now.getTime() - newest.fetchedAt.getTime() > maxAgeMs) {
      done.add(account.shop);
      if (await enqueueAutomationJob(account.shop, "CITY_REFRESH")) queued++;
    }
  }
  return queued;
}

export async function saveCityAlias(shop: string, actorId: string, accountId: string, from: string, cityCode: string) {
  const fromNormalized = normalizeCity(from);
  if (!fromNormalized || fromNormalized.length > 80) throw new LogisticsInputError("Enter the city name as it appears on orders.");
  const city = await db.courierCityCache.findFirst({ where: { shop, accountId, cityCode }, select: { cityName: true } });
  if (!city) throw new LogisticsInputError("Choose a city from this courier's list. Refresh the list if it is empty.");
  await db.courierCityAlias.upsert({
    where: { shop_accountId_fromNormalized: { shop, accountId, fromNormalized } },
    create: { shop, accountId, fromNormalized, cityCode, createdBy: actorId },
    update: { cityCode, createdBy: actorId },
  });
  await writeBookingLog({ shop, kind: "CITY_MAP", outcome: "OK", accountId, actorId, message: `Mapped "${fromNormalized}" to ${city.cityName}.` });
  return `Mapped "${fromNormalized}" to ${city.cityName}.`;
}

export async function deleteCityAlias(shop: string, accountId: string, id: string) {
  const removed = await db.courierCityAlias.deleteMany({ where: { shop, accountId, id } });
  return removed.count ? "Mapping removed." : "That mapping was already removed.";
}

/** Distinct cities from recent orders and failed bookings that the account's list cannot match. */
export async function unmatchedCities(shop: string, accountId: string) {
  const [cities, aliases] = await Promise.all([loadCityList(shop, accountId), loadAliases(shop, accountId)]);
  const [orders, failed] = await Promise.all([
    db.merchantOrder.findMany({
      where: { shop, cancelledAt: null, city: { not: null } }, orderBy: [{ orderDate: "desc" }, { id: "desc" }],
      take: 400, select: { id: true, city: true },
    }),
    db.courierBookingAttempt.findMany({
      where: { shop, accountId, state: "FAILED", errorMessage: { contains: "City mapping" } },
      orderBy: { createdAt: "desc" }, take: 100, select: { orderId: true },
    }),
  ]);
  const failedIds = new Set(failed.map((entry) => entry.orderId));
  const failedOrders = failedIds.size
    ? await db.merchantOrder.findMany({ where: { shop, id: { in: [...failedIds] } }, select: { id: true, city: true } }) : [];
  const counts = new Map<string, { city: string; orders: number; failedBookings: number }>();
  const add = (city: string | null, failedBooking: boolean) => {
    const key = normalizeCity(city);
    if (!key || !city) return;
    const row = counts.get(key) ?? { city: city.trim(), orders: 0, failedBookings: 0 };
    if (failedBooking) row.failedBookings++;
    else row.orders++;
    counts.set(key, row);
  };
  for (const order of orders) add(order.city, false);
  for (const order of failedOrders) add(order.city, true);
  const results: { key: string; city: string; orders: number; failedBookings: number; reason: string; candidates: string[] }[] = [];
  for (const [key, row] of counts) {
    const match: CityMatch = matchCity(row.city, cities, aliases);
    if (match.status === "matched") continue;
    results.push({ key, ...row, reason: match.reason, candidates: match.candidates.slice(0, 5).map((city) => city.name) });
  }
  return { cityCount: cities.length, unmatched: results.sort((a, b) => (b.failedBookings - a.failedBookings) || (b.orders - a.orders)).slice(0, 100) };
}
