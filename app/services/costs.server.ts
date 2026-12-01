import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import db from "../db.server";
import { pakistanOrderDateRange, pakistanOrderDay, parseCostCurrency, parseSkuCostsCsv, skuCostKey, summarizeOrderContribution } from "./costs";
import type { SkuCostInput } from "./costs";
import { FinanceInputError } from "./finance";
import { financeTransaction, recordFinanceAudit } from "./finance.server";

const REPORT_PAGE_SIZE = 50;
type Actor = { shop: string; actorId: string };

function checksum(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export async function saveSkuUnitCost(actor: Actor, input: SkuCostInput, correctionReason?: string) {
  const { sku, currency, effectiveDate, unitCostMinor } = input;
  const key = { shop: actor.shop, sku, currency, effectiveDate };
  return financeTransaction(async (tx) => {
    const previous = await tx.skuUnitCost.findUnique({ where: { shop_sku_currency_effectiveDate: key } });
    if (previous?.unitCostMinor === unitCostMinor) return "existing" as const;
    if (previous && !correctionReason) throw new FinanceInputError("That SKU already has a cost for this date. Provide a correction reason or choose a different effective date.");
    await tx.skuUnitCost.upsert({
      where: { shop_sku_currency_effectiveDate: key },
      create: { ...actor, sku, currency, effectiveDate, unitCostMinor, source: "MANUAL" },
      update: { unitCostMinor, actorId: actor.actorId, source: "MANUAL", sourceDigest: null },
    });
    await recordFinanceAudit(tx, actor, previous ? "SKU_COST_CORRECTED" : "SKU_COST_RECORDED", checksum(skuCostKey(input)), {
      sku, currency, effectiveDate: effectiveDate.toISOString().slice(0, 10), unitCostMinor: unitCostMinor.toString(),
      previousMinor: previous?.unitCostMinor.toString() ?? null, previousSource: previous?.source ?? null,
      previousDigest: previous?.sourceDigest ?? null, reason: correctionReason ?? null,
    });
    return previous ? "corrected" as const : "recorded" as const;
  });
}

export async function importSkuUnitCosts(actor: Actor, csv: string) {
  const records = parseSkuCostsCsv(csv);
  const sourceDigest = checksum(csv);
  return financeTransaction(async (tx) => {
    const previous = await tx.skuUnitCost.findMany({
      where: { shop: actor.shop, OR: records.map(({ sku, currency, effectiveDate }) => ({ sku, currency, effectiveDate })) },
    });
    const previousByKey = new Map(previous.map((record) => [skuCostKey(record), record.unitCostMinor]));
    const pending = records.filter((record) => {
      const saved = previousByKey.get(skuCostKey(record));
      if (saved === undefined) return true;
      if (saved !== record.unitCostMinor) {
        throw new FinanceInputError(`CSV record ${record.sourceRecord} conflicts with an existing cost. Record an explicit manual correction before importing this file again.`);
      }
      return false;
    });
    if (pending.length > 0) {
      await tx.skuUnitCost.createMany({ data: pending.map(({ sku, currency, effectiveDate, unitCostMinor }) => ({
        ...actor, sku, currency, effectiveDate, unitCostMinor, source: "CSV", sourceDigest,
      })) });
      await recordFinanceAudit(tx, actor, "SKU_COSTS_IMPORTED", sourceDigest, { sourceDigest, records: records.length, added: pending.length });
    }
    return { added: pending.length, repeated: records.length - pending.length };
  });
}

export async function loadSkuCosts(shop: string, exactSku: string | null) {
  const records = await db.skuUnitCost.findMany({
    where: { shop, ...(exactSku ? { sku: exactSku } : {}) },
    select: { sku: true, currency: true, effectiveDate: true, unitCostMinor: true, source: true, sourceDigest: true, updatedAt: true },
    orderBy: [{ updatedAt: "desc" }, { sku: "asc" }, { effectiveDate: "desc" }],
    take: 30,
  });
  return records.map((record) => ({
    ...record, unitCostMinor: record.unitCostMinor.toString(),
    effectiveDate: record.effectiveDate.toISOString().slice(0, 10),
    updatedAt: record.updatedAt.toISOString(),
  }));
}

export async function loadOrderContributionReport(shop: string, from: string, to: string, currency: string, requestedPage = 1) {
  const date = pakistanOrderDateRange(from, to);
  const code = parseCostCurrency(currency);
  if (!Number.isSafeInteger(requestedPage) || requestedPage < 1 || requestedPage > 1_000) {
    throw new FinanceInputError("Choose a report page from 1 to 1000.");
  }
  return db.$transaction(async (tx) => {
    const orders = await tx.merchantOrder.findMany({
      where: { shop, currency: code, orderDate: date },
      select: {
        id: true, name: true, orderDate: true, totalMinor: true, paymentStatus: true, paymentMethod: true, cancelledAt: true,
        lines: { select: { id: true, sku: true, quantity: true, currentQuantity: true, unitPriceMinor: true } },
        shipments: { select: { status: true, _count: { select: { returns: true } } } },
      },
      orderBy: [{ orderDate: "desc" }, { id: "desc" }], skip: (requestedPage - 1) * REPORT_PAGE_SIZE, take: REPORT_PAGE_SIZE + 1,
    });
    const page = orders.slice(0, REPORT_PAGE_SIZE);
    if (page.length === 0) return { lines: [], hasMore: false };
    const orderIds = Prisma.join(page.map((order) => order.id));
    const [skuCosts, deductions] = await Promise.all([
      tx.$queryRaw<{ lineId: string; unitCostMinor: bigint; effectiveDate: Date }[]>`
        SELECT l."id" AS "lineId", c."unitCostMinor", c."effectiveDate"
        FROM "MerchantOrder" o JOIN "MerchantOrderLine" l ON l."orderId" = o."id"
        JOIN LATERAL (
          SELECT sc."unitCostMinor", sc."effectiveDate"
          FROM "SkuUnitCost" sc
          WHERE sc."shop" = o."shop" AND sc."sku" = btrim(l."sku") AND sc."currency" = o."currency"
            AND sc."effectiveDate" <= (o."orderDate" + interval '5 hours')::date
          ORDER BY sc."effectiveDate" DESC LIMIT 1
        ) c ON TRUE
        WHERE o."shop" = ${shop} AND o."id" IN (${orderIds}) AND l."currentQuantity" > 0
      `,
      tx.$queryRaw<{ orderId: string; coveredParcels: number; chargesMinor: string; taxMinor: string }[]>`
        SELECT s."orderId", count(DISTINCT s."id")::int AS "coveredParcels",
          sum(r."freightMinor" + r."feesMinor")::text AS "chargesMinor",
          sum(r."incomeWithholdingMinor" + r."salesWithholdingMinor" + r."serviceTaxMinor")::text AS "taxMinor"
        FROM "Shipment" s
        JOIN "FinanceRemittanceRow" r ON r."shop" = s."shop" AND r."trackingNumber" = s."trackingNumber"
        JOIN "FinanceRemittance" b ON b."shop" = r."shop" AND b."id" = r."remittanceId"
          AND b."accountId" = s."accountId" AND b."currency" = s."currency"
        WHERE s."shop" = ${shop} AND s."currency" = ${code} AND s."orderId" IN (${orderIds})
        GROUP BY s."orderId"
      `,
    ]);
    const byLine = new Map(skuCosts.map((entry) => [entry.lineId, entry]));
    const byOrder = new Map(deductions.map((entry) => [entry.orderId, entry]));
    return {
      hasMore: orders.length > REPORT_PAGE_SIZE && requestedPage < 1_000,
      lines: page.map((order) => {
        const calculation = summarizeOrderContribution({
          cancelled: order.cancelledAt !== null,
          paymentStatus: order.paymentStatus,
          hasReturn: order.shipments.some((shipment) => shipment._count.returns > 0 ||
            ["RETURNED", "RETURN_IN_TRANSIT"].includes(shipment.status)),
          lines: order.lines.map((line) => ({ ...line, skuCostMinor: byLine.get(line.id)?.unitCostMinor ?? null })),
        });
        const charges = byOrder.get(order.id);
        return {
          id: order.id, name: order.name, orderDay: pakistanOrderDay(order.orderDate), paymentStatus: order.paymentStatus,
          paymentMethod: order.paymentMethod, orderTotalMinor: order.totalMinor.toString(),
          grossItemsMinor: calculation.grossItemsMinor?.toString() ?? null,
          knownSkuCostMinor: calculation.knownSkuCostMinor?.toString() ?? null,
          estimatedContributionMinor: calculation.estimatedContributionMinor?.toString() ?? null,
          costedLines: calculation.costedLines, activeLines: calculation.activeLines,
          missingSkus: calculation.missingSkus, restrictions: calculation.restrictions,
          shippingChargesMinor: charges?.chargesMinor ?? null, recordedTaxMinor: charges?.taxMinor ?? null,
          coveredParcels: charges?.coveredParcels ?? 0, knownParcels: order.shipments.length,
          costEvidence: order.lines.filter((line) => line.currentQuantity > 0).map((line) => {
            const cost = byLine.get(line.id);
            return { id: line.id, sku: line.sku, currentQuantity: line.currentQuantity, unitPriceMinor: line.unitPriceMinor.toString(),
              unitCostMinor: cost?.unitCostMinor.toString() ?? null, effectiveDate: cost?.effectiveDate.toISOString().slice(0, 10) ?? null };
          }),
        };
      }),
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
