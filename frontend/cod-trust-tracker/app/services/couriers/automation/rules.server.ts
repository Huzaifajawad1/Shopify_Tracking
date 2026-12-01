import db from "../../../db.server";
import { LogisticsInputError } from "../../logistics/inputs";
import { channelWhere } from "../../pos";
import { listAssessmentsForOrders } from "../../order-risk/order-risk.server";
import { bookOrdersViaApi, maxApiBookingOrders } from "../booking.server";
import { installedShops } from "../job-queue.server";
import { hasCapability } from "../providers";
import { enqueueAutomationJob } from "./jobs.server";
import { writeBookingLog } from "./log.server";
import {
  RuleInputError, evaluateRules, parseRuleConditions, serializeConditions,
  type BookingRuleDef, type RuleConditions, type RuleOrder,
} from "./rules";

export const autoBookActor = "system:auto-book";
export const sweepIntervalMs = 10 * 60_000;
const maxRules = 50;
const sweepOrderCap = 200;
const settingsPageSize = 500;

export async function getAutomationSettings(shop: string) {
  const row = await db.bookingAutomationSettings.findUnique({ where: { shop } });
  return { autoBookEnabled: row?.autoBookEnabled ?? false };
}

/** Owner only: the caller checks the role. */
export async function setAutoBookEnabled(shop: string, actorId: string, enabled: boolean) {
  await db.bookingAutomationSettings.upsert({
    where: { shop }, create: { shop, autoBookEnabled: enabled, updatedBy: actorId }, update: { autoBookEnabled: enabled, updatedBy: actorId },
  });
  return enabled ? "Automatic booking is on for rules set to auto-book." : "Automatic booking is off.";
}

function toDef(row: { id: string; priority: number; enabled: boolean; name: string; conditions: unknown; accountId: string; autoBook: boolean }): BookingRuleDef | null {
  try {
    return { id: row.id, priority: row.priority, enabled: row.enabled, name: row.name, conditions: parseRuleConditions(row.conditions), accountId: row.accountId, autoBook: row.autoBook };
  } catch {
    return null; // A row that no longer validates never matches.
  }
}

export async function listRules(shop: string) {
  const rows = await db.bookingRule.findMany({ where: { shop }, orderBy: [{ priority: "asc" }, { id: "asc" }], take: maxRules });
  return rows.map((row) => ({ row, def: toDef(row) }));
}

export type RuleInput = {
  id?: string; name: string; priority: number; enabled: boolean; accountId: string; autoBook: boolean; conditions: unknown;
};

export async function saveRule(shop: string, actorId: string, input: RuleInput) {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new LogisticsInputError("Enter a rule name of at most 80 characters.");
  if (!Number.isInteger(input.priority) || input.priority < 1 || input.priority > 10_000) throw new LogisticsInputError("Priority is a whole number from 1 to 10000.");
  let conditions: RuleConditions;
  try {
    conditions = parseRuleConditions(input.conditions);
  } catch (error) {
    if (error instanceof RuleInputError) throw new LogisticsInputError(error.message);
    throw error;
  }
  const account = await db.courierAccount.findFirst({ where: { shop, id: input.accountId, status: "ACTIVE" }, select: { provider: true } });
  if (!account) throw new LogisticsInputError("Choose an active courier account from this store.");
  if (input.autoBook && !hasCapability(account.provider, "book")) throw new LogisticsInputError("This courier cannot book through the API. Use suggest only.");
  const data = { name, priority: input.priority, enabled: input.enabled, accountId: input.accountId, autoBook: input.autoBook, conditions: serializeConditions(conditions) };
  if (input.id) {
    const updated = await db.bookingRule.updateMany({ where: { shop, id: input.id }, data });
    if (!updated.count) throw new LogisticsInputError("Choose a rule from this store.");
    return "Rule saved.";
  }
  if (await db.bookingRule.count({ where: { shop } }) >= maxRules) throw new LogisticsInputError(`A store can have up to ${maxRules} rules.`);
  await db.bookingRule.create({ data: { ...data, shop, createdBy: actorId } });
  return "Rule added.";
}

export async function deleteRule(shop: string, id: string) {
  const removed = await db.bookingRule.deleteMany({ where: { shop, id } });
  return removed.count ? "Rule deleted." : "That rule was already deleted.";
}

/** Decide, for each order, the facts the pure rules need: risk level and a current COD confirmation. */
export async function ruleOrders(
  shop: string,
  orders: { id: string; paymentMethod: string; city: string | null; totalMinor: bigint; confirmationRevision: number }[],
) {
  const ids = orders.map((order) => order.id);
  const [assessments, confirmations] = await Promise.all([
    ids.length ? listAssessmentsForOrders(shop, ids) : [],
    ids.length ? db.codConfirmation.findMany({ where: { shop, orderId: { in: ids } }, orderBy: { id: "desc" }, select: { orderId: true, revision: true, outcome: true } }) : [],
  ]);
  const level = new Map(assessments.map((entry) => [entry.orderId, entry.level]));
  const latest = new Map<string, { revision: number; outcome: string }>();
  for (const entry of confirmations) if (!latest.has(entry.orderId)) latest.set(entry.orderId, entry);
  return new Map(orders.map((order): [string, RuleOrder] => {
    const confirmation = latest.get(order.id);
    return [order.id, {
      paymentMethod: order.paymentMethod, city: order.city, totalMinor: order.totalMinor,
      riskLevel: level.get(order.id) ?? null,
      codConfirmed: confirmation?.outcome === "CONFIRMED" && confirmation.revision === order.confirmationRevision,
    }];
  }));
}

export type RuleSuggestion = { ruleId: string; ruleName: string; accountId: string; autoBook: boolean };

export async function suggestForOrders(
  shop: string,
  orders: { id: string; paymentMethod: string; city: string | null; totalMinor: bigint; confirmationRevision: number }[],
) {
  const suggestions = new Map<string, RuleSuggestion>();
  if (!orders.length) return suggestions;
  const rules = (await listRules(shop)).map((entry) => entry.def).filter((def): def is BookingRuleDef => def !== null);
  if (!rules.length) return suggestions;
  const facts = await ruleOrders(shop, orders);
  for (const order of orders) {
    const hit = evaluateRules(rules, facts.get(order.id)!);
    if (hit) suggestions.set(order.id, { ruleId: hit.id, ruleName: hit.name, accountId: hit.accountId, autoBook: hit.autoBook });
  }
  return suggestions;
}

/** Shops with automatic booking on and at least one enabled auto-book rule get a sweep every 10 minutes. */
export async function enqueueDueAutoBookSweeps(now = new Date(), scope: { shops?: string[] } = {}) {
  // `scope.shops` limits the pass to those shops (tests sharing a database); the worker passes none and covers every shop.
  let queued = 0;
  let after = "";
  // Page through every shop by name so none is starved by a cap.
  for (;;) {
    const page = await db.bookingAutomationSettings.findMany({
      where: { autoBookEnabled: true, shop: scope.shops ? { gt: after, in: scope.shops } : { gt: after } }, orderBy: { shop: "asc" }, select: { shop: true }, take: settingsPageSize,
    });
    if (!page.length) break;
    after = page[page.length - 1].shop;
    const installed = await installedShops(page.map((row) => row.shop));
    for (const { shop } of page) {
      if (installed.has(shop) && await enqueueSweepIfDue(shop, now)) queued++;
    }
    if (page.length < settingsPageSize) break;
  }
  return queued;
}

async function enqueueSweepIfDue(shop: string, now: Date) {
  {
    const active = await db.bookingRule.findFirst({ where: { shop, enabled: true, autoBook: true }, select: { id: true } });
    if (!active) return false;
    const recent = await db.courierJob.findFirst({
      where: { shop, kind: "AUTO_BOOK_SWEEP", OR: [{ state: { in: ["QUEUED", "RUNNING"] } }, { createdAt: { gt: new Date(now.getTime() - sweepIntervalMs) } }] },
      select: { id: true },
    });
    return !recent && await enqueueAutomationJob(shop, "AUTO_BOOK_SWEEP");
  }
}

export type SweepDeps = { book?: typeof bookOrdersViaApi };

/**
 * AUTO_BOOK_SWEEP: READY orders with no shipment, no live attempt and no earlier automatic attempt are matched
 * against the rules. Auto-book rules queue BOOK jobs of at most 50 orders. Each order gets one automatic try:
 * orders already in an open BOOK job, or with an earlier automatic attempt, are skipped. Staff can book them by hand.
 */
export async function runAutoBookSweep(shop: string, deps: SweepDeps = {}) {
  const book = deps.book ?? bookOrdersViaApi;
  const { autoBookEnabled } = await getAutomationSettings(shop);
  if (!autoBookEnabled) return "Automatic booking is off.";
  const rules = (await listRules(shop)).map((entry) => entry.def).filter((def): def is BookingRuleDef => def !== null && def.enabled);
  if (!rules.some((rule) => rule.autoBook)) return "No enabled auto-book rule.";
  const candidates = await db.merchantOrder.findMany({
    where: {
      shop, readiness: "READY", cancelledAt: null,
      AND: [{ OR: [{ fulfillmentStatus: null }, { fulfillmentStatus: "UNFULFILLED" }] }, channelWhere("COURIER")],
      shipments: { none: { status: { not: "VOIDED" } } }, courierBookingOrders: { none: { reservedOrderId: { not: null } } },
    },
    orderBy: [{ orderDate: "asc" }, { id: "asc" }], take: sweepOrderCap * 2,
    select: { id: true, paymentMethod: true, city: true, totalMinor: true, confirmationRevision: true },
  });
  if (!candidates.length) return null;
  const blocked = await db.courierBookingAttempt.findMany({
    where: { shop, orderId: { in: candidates.map((order) => order.id) }, OR: [{ state: { in: ["PENDING", "REVIEW", "BOOKED", "FAILED"] } }, { createdBy: autoBookActor }] },
    select: { orderId: true },
  });
  const skip = new Set(blocked.map((entry) => entry.orderId));
  const openJobs = await db.courierJob.findMany({ where: { shop, kind: "BOOK", state: { in: ["QUEUED", "RUNNING"] } }, select: { payload: true }, take: 200 });
  for (const job of openJobs) {
    const ids = (job.payload as { orderIds?: unknown } | null)?.orderIds;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") skip.add(id);
  }
  const eligible = candidates.filter((order) => !skip.has(order.id)).slice(0, sweepOrderCap);
  const facts = await ruleOrders(shop, eligible);
  const byAccount = new Map<string, string[]>();
  for (const order of eligible) {
    const hit = evaluateRules(rules, facts.get(order.id)!);
    if (hit?.autoBook) byAccount.set(hit.accountId, [...(byAccount.get(hit.accountId) ?? []), order.id]);
  }
  let queued = 0;
  const failures: string[] = [];
  for (const [accountId, ids] of byAccount) {
    for (let i = 0; i < ids.length; i += maxApiBookingOrders) {
      const chunk = ids.slice(i, i + maxApiBookingOrders);
      try {
        await book(shop, autoBookActor, accountId, chunk);
        queued += chunk.length;
      } catch (error) {
        if (!(error instanceof LogisticsInputError)) throw error;
        failures.push(error.message);
        break;
      }
    }
  }
  const note = `Queued ${queued} order(s) for automatic booking.${failures.length ? ` ${failures[0]}` : ""}`;
  if (queued || failures.length) {
    await writeBookingLog({ shop, kind: "AUTO_BOOK_SWEEP", outcome: failures.length ? "FAILED" : "OK", message: note });
  }
  return failures.length ? note.slice(0, 500) : null;
}
