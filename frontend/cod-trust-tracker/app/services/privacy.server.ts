import type { Prisma } from "@prisma/client";
import db from "../db.server";
import { protectedReference } from "./secrets.server";
import { toShopifyOrderGid } from "./shopify-event";
import { phoneContext } from "./ledger/ledger.server";
import { whatsappRecipientKey } from "./support.server";
import { whatsappRecipient } from "./whatsapp";
import { deleteWorkspaceNavigation } from "./workspace-switch.server";
import { eraseOrderRiskStore, redactOrderRisk } from "./order-risk/order-risk.server";

function externalNumericId(value: unknown): string | null {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof text === "string" && /^[1-9][0-9]{0,21}$/.test(text) ? text : null;
}

function orderIds(value: unknown) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(toShopifyOrderGid).filter((id): id is string => id !== null))];
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

async function lockStore(tx: Prisma.TransactionClient, shop: string, ensureSettings = false) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${shop}, 1))`;
  // Order ingestion serializes with this same row to keep erased orders from reappearing.
  if (ensureSettings) await tx.commerceSettings.createMany({ data: [{ shop }], skipDuplicates: true });
  await tx.$queryRaw`SELECT "shop" FROM "CommerceSettings" WHERE "shop" = ${shop} FOR UPDATE`;
}

export async function uninstallStore(shop: string, occurredAt: Date | null = null) {
  await db.$transaction(async (tx) => {
    await lockStore(tx, shop);
    const store = await tx.storeWorkspace.findUnique({ where: { shop } });
    if (store && occurredAt && store.createdAt > occurredAt) return;
    await tx.storeWorkspace.updateMany({ where: { shop }, data: { uninstalledAt: occurredAt ?? new Date() } });
    await deleteWorkspaceNavigation(tx, shop);
    await tx.shopifyJob.deleteMany({ where: { shop } });
    // Courier jobs need the shop's Shopify session, and rider links expose live delivery details.
    await tx.courierJob.deleteMany({ where: { shop, state: { in: ["QUEUED", "RUNNING"] } } });
    await tx.riderAccessToken.updateMany({ where: { shop, revokedAt: null }, data: { revokedAt: new Date() } });
    // Public statement links show ledger rows, and reminders message customers: both stop with the install.
    await tx.statementShare.updateMany({ where: { shop, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.whatsAppReminderSetting.updateMany({ where: { shop, enabled: true }, data: { enabled: false } });
    await tx.session.deleteMany({ where: { shop } });
  }, { timeout: 15_000 });
}

export async function recordDataRequest(shop: string, payload: unknown) {
  const value = object(payload);
  const requestId = externalNumericId(object(value.data_request).id);
  if (!requestId) throw new Response("Invalid data request identifier.", { status: 400 });
  await db.dataAccessRequest.createMany({
    data: [{
      shop,
      requestId,
      customerId: externalNumericId(object(value.customer).id),
      orderIds: orderIds(value.orders_requested),
    }],
    skipDuplicates: true,
  });
}

// Ledger rows are append-only. Inside this transaction the trigger allows changing only the free-text
// identifiers, so amounts, dates and balances stay exactly as posted.
async function redactLedger(tx: Prisma.TransactionClient, shop: string, orderIds: string[], phone: string | null) {
  const phoneRef = phone ? protectedReference(phone, phoneContext(shop)) : null;
  const parties = phoneRef ? await tx.ledgerParty.findMany({ where: { shop, phoneRef }, select: { id: true } }) : [];
  if (!orderIds.length && !parties.length) return;
  await tx.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', true)`;
  const entries = orderIds.length
    ? await tx.ledgerEntry.findMany({ where: { shop, sourceType: "ORDER", sourceId: { in: orderIds } }, select: { id: true, sourceId: true } })
    : [];
  for (const entry of entries) {
    await tx.ledgerEntry.updateMany({
      where: { shop, id: entry.id },
      data: {
        reference: "Redacted order", note: "",
        sourceId: `redacted:${protectedReference(entry.sourceId ?? entry.id, `redacted-ledger-source:${shop}`)}`,
      },
    });
  }
  if (entries.length) {
    // Reversals can repeat the original reference.
    await tx.ledgerEntry.updateMany({
      where: { shop, reversesEntryId: { in: entries.map((entry) => entry.id) } }, data: { reference: "Redacted order" },
    });
  }
  // Courier-party postings (delivered COD, remittance settlements and their reversals) carry
  // "order name · tracking number" in the reference. Scrub them for the redacted orders' parcels.
  const trackingNumbers = orderIds.length
    ? (await tx.shipment.findMany({ where: { shop, orderId: { in: orderIds } }, select: { trackingNumber: true } }))
      .map((shipment) => shipment.trackingNumber).filter((value): value is string => Boolean(value))
    : [];
  if (trackingNumbers.length) {
    await tx.ledgerEntry.updateMany({
      where: {
        shop, sourceType: { in: ["SHIPMENT_COD", "COURIER_REMITTANCE_ROW", "REVERSAL"] },
        OR: trackingNumbers.map((tracking) => ({ reference: { contains: tracking } })),
      },
      data: { reference: "Redacted order" },
    });
  }
  for (const party of parties) {
    await tx.ledgerPartyPhone.deleteMany({ where: { shop, partyId: party.id } });
    await tx.statementShare.updateMany({ where: { shop, partyId: party.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.whatsAppReminderSend.deleteMany({ where: { shop, partyId: party.id } });
    // The name is unique per kind, so each redacted party gets a distinct non-identifying suffix.
    await tx.ledgerParty.updateMany({
      where: { shop, id: party.id },
      data: {
        displayName: `Redacted customer ${protectedReference(party.id, `redacted-ledger-party:${shop}`).slice(0, 8)}`,
        phoneRef: null, phoneHint: null, whatsappOptIn: false, notes: "",
      },
    });
  }
}

export async function redactCustomerOrders(shop: string, payload: unknown) {
  const value = object(payload);
  const ids = orderIds(value.orders_to_redact);
  const customer = object(value.customer);
  const customerId = externalNumericId(customer.id);
  const phone = typeof customer.phone === "string" ? whatsappRecipient(customer.phone) : null;

  await db.$transaction(async (tx) => {
    // Also create the lock row when redaction arrives before the first order sync.
    await lockStore(tx, shop, true);
    if (ids.length > 0) {
      await tx.redactedOrder.createMany({
        data: ids.map((id) => ({ shop, externalId: protectedReference(id, `redacted-order:${shop}`) })),
        skipDuplicates: true,
      });
      await tx.shopifyJob.deleteMany({ where: { shop, resourceId: { in: ids } } });
      const orders = await tx.merchantOrder.findMany({
        where: { shop, externalId: { in: ids } },
        select: { id: true, shipments: { select: { accountId: true, trackingNumber: true } } },
      });
      const orderIds = orders.map((order) => order.id);
      await redactLedger(tx, shop, orderIds, phone);
      await redactOrderRisk(tx, shop, { orderIds, phone: typeof customer.phone === "string" ? customer.phone : null });
      if (orderIds.length) {
        await tx.supportCase.deleteMany({ where: { shop, orderId: { in: orderIds } } });
        await tx.whatsAppDispatch.deleteMany({ where: { shop, orderId: { in: orderIds } } });
      }
      const shipmentIds = (await tx.shipment.findMany({
        where: { shop, orderId: { in: orderIds } }, select: { id: true },
      })).map((shipment) => shipment.id);
      if (orderIds.length) {
        await tx.courierBookingAttempt.deleteMany({ where: { shop, orderId: { in: orderIds } } });
        await tx.bookingRebookLink.deleteMany({ where: { shop, orderId: { in: orderIds } } });
        await tx.bookingEditAudit.deleteMany({ where: { shop, orderId: { in: orderIds } } });
        await tx.bookingPreference.deleteMany({ where: { shop, orderId: { in: orderIds } } });
        await tx.bookingLogEntry.deleteMany({ where: { shop, OR: [{ orderId: { in: orderIds } }, { shipmentId: { in: shipmentIds } }] } });
      }
      if (shipmentIds.length) {
        await tx.riderActionLog.deleteMany({ where: { shop, shipmentId: { in: shipmentIds } } });
        await tx.riderAssignment.deleteMany({ where: { shop, shipmentId: { in: shipmentIds } } });
        await tx.loadsheetItem.deleteMany({ where: { shop, shipmentId: { in: shipmentIds } } });
        const invoiceLines = await tx.courierInvoiceLine.findMany({
          where: { shop, shipmentId: { in: shipmentIds } }, select: { id: true },
        });
        for (const line of invoiceLines) {
          // Keep invoice amounts as finance evidence and remove references that resolve to the buyer's order.
          await tx.courierInvoiceLine.updateMany({
            where: { shop, id: line.id },
            data: { trackingNumber: `redacted-${line.id}`, shipmentId: null, orderName: null },
          });
        }
      }
      const shipments = orders.flatMap((order) => order.shipments);
      if (shipments.length) {
        const remittanceRows = await tx.financeRemittanceRow.findMany({
          where: { shop, OR: shipments.map(({ accountId, trackingNumber }) => ({
            trackingNumber, remittance: { accountId },
          })) },
          select: { id: true },
        });
        for (const row of remittanceRows) {
          // Preserve monetary evidence while removing identifiers that can resolve to the buyer.
          await tx.financeRemittanceRow.updateMany({
            where: { shop, id: row.id },
            data: { trackingNumber: "[redacted]", rowReference: `redacted-${row.id}` },
          });
        }
      }
      // Order items, review history, shipments and physical returns are order-linked.
      await tx.merchantOrder.deleteMany({ where: { shop, externalId: { in: ids } } });
    }
    if (!ids.length && phone) await redactLedger(tx, shop, [], phone);
    if (!ids.length && typeof customer.phone === "string") {
      await redactOrderRisk(tx, shop, { phone: customer.phone });
    }
    if (phone) await tx.whatsAppSuppression.deleteMany({ where: { shop, recipientKey: whatsappRecipientKey(shop, phone) } });
    if (customerId) await tx.dataAccessRequest.deleteMany({ where: { shop, customerId } });
  }, { timeout: 15_000 });
}

export async function redactStore(shop: string) {
  await db.$transaction(async (tx) => {
    await lockStore(tx, shop);
    await deleteWorkspaceNavigation(tx, shop);
    await eraseOrderRiskStore(tx, shop);
    // Ledger tables are append-only; this transaction-local setting permits store erasure.
    await tx.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', true)`;
    await tx.statementShare.deleteMany({ where: { shop } });
    await tx.invoiceLine.deleteMany({ where: { shop } });
    await tx.invoice.deleteMany({ where: { shop } });
    await tx.invoiceCounter.deleteMany({ where: { shop } });
    await tx.ledgerReminder.deleteMany({ where: { shop } });
    await tx.ledgerPartyPhone.deleteMany({ where: { shop } });
    await tx.whatsAppReminderSend.deleteMany({ where: { shop } });
    await tx.whatsAppReminderSetting.deleteMany({ where: { shop } });
    await tx.cashbookEntry.deleteMany({ where: { shop } });
    await tx.ledgerEntry.deleteMany({ where: { shop } });
    await tx.ledgerParty.deleteMany({ where: { shop } });
    await tx.ledgerSetting.deleteMany({ where: { shop } });
    await tx.courierInvoicePayment.deleteMany({ where: { shop } });
    await tx.courierInvoiceLine.deleteMany({ where: { shop } });
    await tx.courierInvoice.deleteMany({ where: { shop } });
    await tx.riderCashHandover.deleteMany({ where: { shop } });
    await tx.riderActionLog.deleteMany({ where: { shop } });
    await tx.riderAssignment.deleteMany({ where: { shop } });
    await tx.riderAccessToken.deleteMany({ where: { shop } });
    await tx.riderCounter.deleteMany({ where: { shop } });
    await tx.rider.deleteMany({ where: { shop } });
    await tx.loadsheetItem.deleteMany({ where: { shop } });
    await tx.loadsheet.deleteMany({ where: { shop } });
    await tx.loadsheetCounter.deleteMany({ where: { shop } });
    await tx.labelSettings.deleteMany({ where: { shop } });
    await tx.labelLogo.deleteMany({ where: { shop } });
    await tx.courierSyncSettings.deleteMany({ where: { shop } });
    await tx.courierCsvTemplate.deleteMany({ where: { shop } });
    await tx.bookingLogEntry.deleteMany({ where: { shop } });
    await tx.bookingAccountOption.deleteMany({ where: { shop } });
    await tx.bookingAutomationSettings.deleteMany({ where: { shop } });
    await tx.bookingRule.deleteMany({ where: { shop } });
    await tx.courierCityAlias.deleteMany({ where: { shop } });
    await tx.courierCityCache.deleteMany({ where: { shop } });
    await tx.courierJob.deleteMany({ where: { shop } });
    await tx.courierBookingAttempt.deleteMany({ where: { shop } });
    await tx.bookingRebookLink.deleteMany({ where: { shop } });
    await tx.bookingEditAudit.deleteMany({ where: { shop } });
    await tx.bookingPreference.deleteMany({ where: { shop } });
    await tx.accountFulfilmentSetting.deleteMany({ where: { shop } });
    await tx.shipperProfile.deleteMany({ where: { shop } });
    await tx.trackingBrand.deleteMany({ where: { shop } });
    await tx.rateLimitBucket.deleteMany({ where: { shop } });
    await tx.financeAudit.deleteMany({ where: { shop } });
    await tx.financeClose.deleteMany({ where: { shop } });
    await tx.financeDispute.deleteMany({ where: { shop } });
    await tx.financeAllocation.deleteMany({ where: { shop } });
    await tx.financeRemittanceImport.deleteMany({ where: { shop } });
    await tx.financeBankImport.deleteMany({ where: { shop } });
    await tx.supportCase.deleteMany({ where: { shop } });
    await tx.whatsAppDispatch.deleteMany({ where: { shop } });
    await tx.whatsAppSuppression.deleteMany({ where: { shop } });
    await tx.whatsAppConnection.deleteMany({ where: { shop } });
    await tx.stockCorrection.deleteMany({ where: { shop } });
    await tx.expenseAttachment.deleteMany({ where: { shop } });
    await tx.expense.deleteMany({ where: { shop } });
    await tx.recurringExpense.deleteMany({ where: { shop } });
    await tx.expenseCategory.deleteMany({ where: { shop } });
    await tx.supplierPayment.deleteMany({ where: { shop } });
    await tx.supplierPayable.deleteMany({ where: { shop } });
    await tx.stockReorderSetting.deleteMany({ where: { shop } });
    await tx.posLocationSetting.deleteMany({ where: { shop } });
    await tx.purchaseOrder.deleteMany({ where: { shop } });
    await tx.supplier.deleteMany({ where: { shop } });
    await tx.skuUnitCost.deleteMany({ where: { shop } });
    await tx.merchantOrder.deleteMany({ where: { shop } });
    await tx.courierRateCard.deleteMany({ where: { shop } });
    await tx.courierAccount.deleteMany({ where: { shop } });
    await tx.commerceSettings.deleteMany({ where: { shop } });
    await tx.dataAccessRequest.deleteMany({ where: { shop } });
    await tx.redactedOrder.deleteMany({ where: { shop } });
    await tx.shopifyJob.deleteMany({ where: { shop } });
    await tx.session.deleteMany({ where: { shop } });
    await tx.storeWorkspace.deleteMany({ where: { shop } });
  }, { timeout: 15_000 });
}
