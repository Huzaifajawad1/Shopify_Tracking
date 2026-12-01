import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";
import { BANK_HEADERS, REMITTANCE_HEADERS } from "../app/services/finance";
import { shipmentHeaders } from "../app/services/logistics/inputs";
import { pakistanReportPeriod } from "../app/services/report-period";

const testDatabase = process.env.OPERATIONS_TEST_DATABASE_URL;

test("a Shopify COD order moves through buyer confirmation, courier booking import and delivery to a verified bank close", {
  skip: !testDatabase ? "Set OPERATIONS_TEST_DATABASE_URL to a disposable migrated database." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabase!;
  process.env.OPERATIONS_ENCRYPTION_KEY = Buffer.alloc(32, 82).toString("base64");
  const { default: db } = await import("../app/db.server");
  const { syncShopifyOrder, recordCodConfirmation, reviewOrder } = await import("../app/services/orders.server");
  const { previewShipmentImport, importShipments, dispatchShipments, recordShipmentStatus } = await import("../app/services/logistics/shipments.server");
  const { getPickChecklist, recordPickCheck } = await import("../app/services/logistics/picking.server");
  const {
    createFinanceClose, getFinanceCloseExport, importBankCredits, importRemittances, listFinanceCloses, loadFinanceWorkspace, reviewAllocation,
  } = await import("../app/services/finance.server");
  const { redactCustomerOrders, redactStore } = await import("../app/services/privacy.server");
  const { readOperationsReport, reportCsv } = await import("../app/services/reports.server");
  const shop = `order-to-payout-${randomUUID().slice(0, 8)}.myshopify.com`;
  const actor = { shop, actorId: "fixture-finance" };
  const gid = "gid://shopify/Order/10001";
  const date = "2026-11-20T09:00:00Z";
  const money = { shopMoney: { amount: "2500.00", currencyCode: "PKR" } };
  const admin: ShopifyGraphqlClient = { async graphql(_query, { variables }) {
    assert.equal(variables.id, gid);
    return Response.json({ data: { order: {
      id: gid, name: "#10001", sourceName: "web", processedAt: date, updatedAt: date, cancelledAt: null,
      displayFinancialStatus: "PENDING", displayFulfillmentStatus: "UNFULFILLED",
      paymentGatewayNames: ["Cash on Delivery (COD)"], shippingAddress: { city: "Karachi" },
      currentTotalPriceSet: money,
      lineItems: {
        nodes: [{
          id: "gid://shopify/LineItem/10002", title: "Fixture shirt", sku: "FIXTURE-SHIRT", quantity: 1, currentQuantity: 1,
          variant: { id: "gid://shopify/ProductVariant/10003" }, originalUnitPriceSet: money,
        }],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    } } });
  } };

  try {
    await db.storeWorkspace.create({ data: { shop } });
    const orderId = await syncShopifyOrder(admin, shop, gid);
    assert.ok(orderId);
    assert.equal(await syncShopifyOrder(admin, shop, gid), orderId);
    const imported = await db.merchantOrder.findUniqueOrThrow({ where: { id: orderId } });
    assert.equal(await recordCodConfirmation(shop, "fixture-support", {
      orderId, revision: imported.confirmationRevision, previousId: 0, channel: "CALL", outcome: "CONFIRMED",
    }), null);
    assert.equal(await reviewOrder(shop, orderId, imported.readiness, imported.updatedAt.toISOString(), "READY", "fixture-owner"), null);
    const account = await db.courierAccount.create({ data: { shop, provider: "TCS", label: "Fixture" } });
    const bookings = [shipmentHeaders.join(","), `${orderId},PKT-10001,250000,1`].join("\n");
    const preview = await previewShipmentImport(shop, account.id, bookings);
    assert.equal(preview.ready, 1);
    assert.deepEqual(await importShipments(shop, "fixture-operator", account.id, bookings, preview.checksum), { created: 1, duplicate: 0 });
    const shipment = await db.shipment.findFirstOrThrow({ where: { shop, orderId } });
    const checklist = await getPickChecklist(shop, shipment.id);
    const line = await db.merchantOrderLine.findFirstOrThrow({ where: { orderId } });
    const counts = new FormData();
    counts.set(`picked:${line.id}`, "1");
    await recordPickCheck(shop, "fixture-operator", shipment.id, checklist.checklistHash, counts);
    assert.equal(await dispatchShipments(shop, "fixture-operator", account.id, [shipment.id]), 1);
    await recordShipmentStatus(shop, "fixture-operator", shipment.id, "DISPATCHED", "DELIVERED", new Date(), "Carrier confirmation");
    const report = await readOperationsReport(shop, pakistanReportPeriod(null, null)!, true);
    assert.equal(report.courierCities[0]?.city, "Karachi");
    assert.equal(report.courierCities[0]?.delivered, "1");
    assert.match(reportCsv(report), /"courier_city","TCS"/);
    assert.equal((await loadFinanceWorkspace(shop, null, null)).outstanding[0]?.trackingNumber, "PKT-10001");
    assert.equal((await db.merchantOrder.findUniqueOrThrow({ where: { id: orderId } })).paymentStatus, "PENDING");

    await importRemittances(actor, account.id, [
      REMITTANCE_HEADERS.join(","),
      "pay-10001,2026-11-24,transfer-10001,PKR,row-10001,PKT-10001,250000,15000,2000,5000,0,3000,0,225000",
    ].join("\n"));
    const remittance = await db.financeRemittance.findFirstOrThrow({ where: { shop } });
    const beforeBank = await loadFinanceWorkspace(shop, remittance.id, null);
    assert.equal(beforeBank.detail?.remainingMinor, "225000");
    assert.equal(beforeBank.detail?.exactCredit, null);
    assert.equal(beforeBank.detail?.rows[0]?.order, "#10001");
    assert.equal(beforeBank.detail?.rows[0]?.orderId, orderId);
    assert.equal(beforeBank.detail?.rows[0]?.shipmentId, shipment.id);
    assert.deepEqual(beforeBank.detail?.rows[0]?.deductions, [
      { label: "Freight", amountMinor: "15000" },
      { label: "Courier fees", amountMinor: "2000" },
      { label: "Income tax withholding", amountMinor: "5000" },
      { label: "Service tax", amountMinor: "3000" },
    ]);
    await importBankCredits(actor, "Bank", [
      BANK_HEADERS.join(","),
      "bank-10001,2026-11-25,transfer-10001,PKR,225000",
    ].join("\n"));
    const candidate = (await loadFinanceWorkspace(shop, remittance.id, null)).detail?.exactCredit;
    assert.ok(candidate);
    await reviewAllocation(actor, { method: "EXACT", requestKey: randomUUID(), remittanceId: remittance.id, bankCreditId: candidate.id });
    assert.equal((await loadFinanceWorkspace(shop, remittance.id, null)).detail?.remainingMinor, "0");
    const closeId = await createFinanceClose(actor, {
      requestKey: randomUUID(), from: "2026-11-01", to: "2026-11-30", currency: "PKR", note: "Fixture close",
    });
    assert.equal((await listFinanceCloses(shop))[0]?.totals.bankVerifiedMinor, "225000");
    const closed = await getFinanceCloseExport(shop, closeId);
    assert.ok(closed?.digest);
    await redactCustomerOrders(shop, { customer: { id: 20001 }, orders_to_redact: [10001] });
    assert.equal(await db.codConfirmation.count({ where: { shop } }), 0);
    const redacted = await db.financeRemittanceRow.findFirstOrThrow({ where: { shop } });
    assert.equal(redacted.trackingNumber, "[redacted]");
    assert.equal(redacted.netMinor, 225000n);
    assert.deepEqual(await getFinanceCloseExport(shop, closeId), closed);
  } finally {
    await redactStore(shop);
    await db.$disconnect();
  }
});
