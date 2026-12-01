import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";
import { parseSkuUnitCost, SKU_COST_HEADERS } from "../app/services/costs";
import { REMITTANCE_HEADERS } from "../app/services/finance";

const enabled = env.RUN_FINANCE_DB_TEST === "1";
const header = SKU_COST_HEADERS.join(",");

test("Postgres resolves costs as of the selected order day, isolates stores and keeps recorded deductions separate", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { importSkuUnitCosts, loadOrderContributionReport, loadSkuCosts, saveSkuUnitCost } = await import("../app/services/costs.server");
  const { importRemittances } = await import("../app/services/finance.server");
  const suffix = randomUUID();
  const shop = `costs-${suffix}.myshopify.com`;
  const other = `costs-other-${suffix}.myshopify.com`;
  const actor = { shop, actorId: "tester" };
  const otherActor = { shop: other, actorId: "other-tester" };
  const csv = `${header}\nSKU-A,PKR,2026-11-19,300\nSKU-A,PKR,2026-11-20,400\nSKU-A,PKR,2026-11-21,500\nSKU-A,USD,2026-11-20,1`;

  try {
    const imports = await Promise.all([importSkuUnitCosts(actor, csv), importSkuUnitCosts(actor, csv)]);
    assert.deepEqual(imports.sort((a, b) => b.added - a.added), [{ added: 4, repeated: 0 }, { added: 0, repeated: 4 }]);
    await saveSkuUnitCost(otherActor, parseSkuUnitCost("SKU-A", "PKR", "2026-11-20", "20000"));
    await assert.rejects(importSkuUnitCosts(actor, `${header}\nNEW-SKU,PKR,2026-11-19,300\nSKU-A,PKR,2026-11-20,401`), /conflicts/);
    assert.equal((await loadSkuCosts(shop, "NEW-SKU")).length, 0);
    await assert.rejects(saveSkuUnitCost(actor, parseSkuUnitCost("SKU-A", "PKR", "2026-11-20", "425")), /Provide a correction reason/);
    assert.equal(await saveSkuUnitCost(actor, parseSkuUnitCost("SKU-A", "PKR", "2026-11-20", "450"), "Corrected supplier unit cost"), "corrected");
    assert.equal((await loadSkuCosts(shop, "SKU-A")).length, 4);
    const audit = await db.financeAudit.findFirstOrThrow({ where: { shop, action: "SKU_COST_CORRECTED" } });
    assert.match(JSON.stringify(audit.details), /"previousMinor":"400"/);

    const orderDate = new Date("2026-11-19T19:10:00Z");
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: "synthetic-SKU-order", name: "#COST-TEST", source: "SHOPIFY", currency: "PKR", totalMinor: 2100n,
      paymentMethod: "COD", paymentStatus: "PENDING", orderDate, sourceUpdatedAt: orderDate,
      lines: { create: { externalId: "synthetic-line", title: "SKU cost test", sku: "SKU-A", quantity: 2, currentQuantity: 2, unitPriceMinor: 1100n } },
    } });
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Test courier" } });
    const shipment = await db.shipment.create({ data: { shop, orderId: order.id, provider: account.provider, accountId: account.id,
      trackingNumber: "SYNTHETIC-CN", status: "DELIVERED", statusAt: orderDate, codMinor: 2100n, currency: "PKR" } });
    await importRemittances(actor, account.id, `${REMITTANCE_HEADERS.join(",")}\nbatch,2026-11-21,transfer,PKR,row,SYNTHETIC-CN,2200,50,30,10,20,5,0,2085`);

    const report = await loadOrderContributionReport(shop, "2026-11-20", "2026-11-20", "PKR");
    assert.equal(report.lines.length, 1);
    assert.deepEqual(report.lines[0]?.costEvidence.map(({ effectiveDate, unitCostMinor }) => [effectiveDate, unitCostMinor]), [["2026-11-20", "450"]]);
    assert.equal(report.lines[0]?.orderTotalMinor, "2100");
    assert.equal(report.lines[0]?.grossItemsMinor, "2200");
    assert.equal(report.lines[0]?.knownSkuCostMinor, "900");
    assert.equal(report.lines[0]?.estimatedContributionMinor, "1300");
    assert.equal(report.lines[0]?.shippingChargesMinor, "80");
    assert.equal(report.lines[0]?.recordedTaxMinor, "35");
    assert.equal(report.lines[0]?.coveredParcels, 1);
    assert.equal((await loadOrderContributionReport(other, "2026-11-20", "2026-11-20", "PKR")).lines.length, 0);
    assert.equal((await loadOrderContributionReport(shop, "2026-11-19", "2026-11-19", "PKR")).lines.length, 0);
    await db.shipment.update({ where: { id: shipment.id }, data: { status: "RETURNED" } });
    const returned = (await loadOrderContributionReport(shop, "2026-11-20", "2026-11-20", "PKR")).lines[0];
    assert.equal(returned?.estimatedContributionMinor, null);
    assert.match(returned?.restrictions.join(" ") ?? "", /Recorded return/);
  } finally {
    const where = { shop: { in: [shop, other] } };
    await db.$transaction([
      db.financeAudit.deleteMany({ where }),
      db.financeRemittanceImport.deleteMany({ where }),
      db.merchantOrder.deleteMany({ where }),
      db.courierAccount.deleteMany({ where }),
      db.skuUnitCost.deleteMany({ where }),
    ]);
    await db.$disconnect();
  }
});
