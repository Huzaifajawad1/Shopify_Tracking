import db from "../db.server";
import { CsvInputError } from "./csv";
import { lineSnapshotKey, orderSnapshotKey, parseMarketplaceOrders } from "./marketplace-import";
import { ensureCommerceSettings, lockCommerceSettings } from "./orders.server";

export async function importMarketplaceOrders(shop: string, csv: string) {
  const parsed = parseMarketplaceOrders(csv);
  await ensureCommerceSettings(shop);
  return db.$transaction(async (tx) => {
    await lockCommerceSettings(tx, shop);
    const results = { created: 0, updated: 0, duplicates: 0, stale: 0, rows: parsed.rows };
    for (const { lines, firstRow, ...record } of parsed.orders) {
      const where = { shop_externalId: { shop, externalId: record.externalId } };
      const existing = await tx.merchantOrder.findUnique({ where, include: { lines: true } });
      if (!existing) {
        const readiness = record.cancelledAt ? "HOLD" : "PENDING";
        await tx.merchantOrder.create({
          data: { ...record, shop, readiness, lines: { createMany: { data: lines } } },
        });
        results.created++;
        continue;
      }
      if (record.sourceUpdatedAt < existing.sourceUpdatedAt) {
        results.stale++;
        continue;
      }
      const existingById = new Map(existing.lines.map((line) => [line.externalId, line]));
      const nextIds = new Set(lines.map((line) => line.externalId));
      const changed = lines.filter((line) => {
        const before = existingById.get(line.externalId);
        return !before || lineSnapshotKey(before) !== lineSnapshotKey(line);
      });
      const removed = existing.lines.filter((line) => !nextIds.has(line.externalId)).map((line) => line.id);
      if (record.sourceUpdatedAt.getTime() === existing.sourceUpdatedAt.getTime()) {
        if (orderSnapshotKey(existing) !== orderSnapshotKey(record) || changed.length || removed.length) {
          throw new CsvInputError(`CSV record ${firstRow}. This update timestamp already exists with different order details.`);
        }
        results.duplicates++;
        continue;
      }
      const needsReview = changed.length > 0 || removed.length > 0
        || existing.totalMinor !== record.totalMinor || existing.currency !== record.currency
        || existing.city !== record.city || existing.paymentMethod !== record.paymentMethod
        || existing.paymentStatus !== record.paymentStatus || existing.fulfillmentStatus !== record.fulfillmentStatus;
      const readiness = record.cancelledAt ? "HOLD" : needsReview && existing.readiness === "READY"
        ? "REVIEW"
        : existing.readiness;
      await tx.merchantOrder.update({ where, data: {
        ...record,
        readiness,
        ...((needsReview || Boolean(record.cancelledAt) !== Boolean(existing.cancelledAt))
          ? { confirmationRevision: { increment: 1 } } : {}),
      } });
      if (removed.length) {
        await tx.merchantOrderLine.deleteMany({ where: { orderId: existing.id, id: { in: removed } } });
      }
      for (const line of changed) {
        await tx.merchantOrderLine.upsert({
          where: { orderId_externalId: { orderId: existing.id, externalId: line.externalId } },
          create: { ...line, orderId: existing.id },
          update: line,
        });
      }
      results.updated++;
    }
    return results;
  }, { timeout: 20_000 });
}
