import { createHash } from "node:crypto";
import db from "../db.server";
import { safeCsv } from "./finance";
import { buildZip } from "./zip";
import { bucketKey, hitRateLimit } from "./rate-limit.server";

type ExportClient = Pick<typeof db, "ledgerParty" | "ledgerEntry" | "cashbookEntry" | "expenseCategory" | "expense" | "recurringExpense"
  | "expenseAttachment" | "supplier" | "purchaseOrder" | "purchaseOrderLine" | "purchaseReceipt" | "purchaseReceiptLine" | "supplierPayable"
  | "supplierPayment" | "financeRemittanceImport" | "financeRemittance" | "financeRemittanceRow" | "financeBankImport" | "financeBankCredit" | "financeAllocation">;

/** A refusal whose message is safe to show to the merchant. */
export class ExportRefusedError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ExportRefusedError";
  }
}
export const exportTooLargeMessage = "Export too large. Use a date range or contact support for a database dump.";
const maxTotalRows = 500_000;

const pageSize = 2000;
const maxRowsPerTable = 250_000;
type Cell = string | bigint | number | null;
type Row = readonly Cell[];

const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : "");
const stamp = (value: Date | null) => (value ? value.toISOString() : "");

interface Table {
  file: string;
  header: string[];
  /** Returns rows after the given id, in id order, with the id as the first cell. */
  page: (after: string | null) => Promise<Row[]>;
}

const afterId = (after: string | null) => (after ? { id: { gt: after } } : {});

export function exportTables(shop: string, client: ExportClient = db): Table[] {
  const base = (after: string | null) => ({ where: { shop, ...afterId(after) }, orderBy: { id: "asc" as const }, take: pageSize });
  return [
    { file: "ledger/parties.csv", header: ["id", "type", "name", "phone_hint", "supplier_id", "credit_limit_minor", "archived_at", "created_at"],
      page: async (after) => (await client.ledgerParty.findMany(base(after))).map((r) => [r.id, r.kind, r.displayName, r.phoneHint ?? "", r.supplierId ?? "", r.creditLimitMinor, stamp(r.archivedAt), stamp(r.createdAt)]) },
    { file: "ledger/entries.csv", header: ["id", "party_id", "direction", "amount_minor", "currency", "date", "method", "reference", "source_type", "source_id", "reverses_entry_id", "due_on", "note", "created_by", "created_at"],
      page: async (after) => (await client.ledgerEntry.findMany(base(after))).map((r) => [r.id, r.partyId, r.direction, r.amountMinor, r.currency, day(r.occurredOn), r.method, r.reference, r.sourceType, r.sourceId ?? "", r.reversesEntryId ?? "", day(r.dueOn), r.note, r.createdBy, stamp(r.createdAt)]) },
    { file: "cashbook/entries.csv", header: ["id", "account", "direction", "amount_minor", "category", "date", "reference", "ledger_entry_id", "reverses_id", "source_type", "source_id", "created_by", "created_at"],
      page: async (after) => (await client.cashbookEntry.findMany(base(after))).map((r) => [r.id, r.account, r.direction, r.amountMinor, r.category, day(r.occurredOn), r.reference, r.ledgerEntryId ?? "", r.reversesId ?? "", r.sourceType ?? "", r.sourceId ?? "", r.createdBy, stamp(r.createdAt)]) },
    { file: "expenses/categories.csv", header: ["id", "name", "archived_at"],
      page: async (after) => (await client.expenseCategory.findMany(base(after))).map((r) => [r.id, r.name, stamp(r.archivedAt)]) },
    { file: "expenses/expenses.csv", header: ["id", "category_id", "amount_minor", "date", "account", "note", "recurring_id", "period", "created_by", "created_at"],
      page: async (after) => (await client.expense.findMany(base(after))).map((r) => [r.id, r.categoryId, r.amountMinor, day(r.occurredOn), r.account, r.note, r.recurringId ?? "", r.period ?? "", r.createdBy, stamp(r.createdAt)]) },
    { file: "expenses/recurring.csv", header: ["id", "category_id", "amount_minor", "account", "day_of_month", "start_month", "note", "ended_at"],
      page: async (after) => (await client.recurringExpense.findMany(base(after))).map((r) => [r.id, r.categoryId, r.amountMinor, r.account, r.dayOfMonth, r.startMonth, r.note, stamp(r.endedAt)]) },
    { file: "expenses/attachments.csv", header: ["id", "expense_id", "content_type", "bytes", "sha256"],
      page: async (after) => (await client.expenseAttachment.findMany({ ...base(after), select: { id: true, expenseId: true, contentType: true, byteSize: true, sha256: true } })).map((r) => [r.id, r.expenseId, r.contentType, r.byteSize, r.sha256]) },
    { file: "purchasing/suppliers.csv", header: ["id", "name", "created_at"],
      page: async (after) => (await client.supplier.findMany(base(after))).map((r) => [r.id, r.name, stamp(r.createdAt)]) },
    { file: "purchasing/orders.csv", header: ["id", "supplier_id", "reference", "location", "status", "payment_terms_days", "created_by", "created_at"],
      page: async (after) => (await client.purchaseOrder.findMany(base(after))).map((r) => [r.id, r.supplierId, r.reference, r.locationName, r.status, r.paymentTermsDays, r.createdBy, stamp(r.createdAt)]) },
    { file: "purchasing/order_lines.csv", header: ["id", "purchase_order_id", "inventory_item_id", "sku", "label", "ordered", "received", "unit_cost_minor"],
      page: async (after) => (await client.purchaseOrderLine.findMany(base(after))).map((r) => [r.id, r.purchaseOrderId, r.itemId, r.sku ?? "", r.itemLabel, r.ordered, r.received, r.unitCostMinor]) },
    { file: "purchasing/receipts.csv", header: ["id", "purchase_order_id", "reference", "received_by", "received_at"],
      page: async (after) => (await client.purchaseReceipt.findMany(base(after))).map((r) => [r.id, r.purchaseOrderId, r.reference, r.receivedBy, stamp(r.receivedAt)]) },
    { file: "purchasing/receipt_lines.csv", header: ["id", "receipt_id", "order_line_id", "quantity"],
      page: async (after) => (await client.purchaseReceiptLine.findMany(base(after))).map((r) => [r.id, r.receiptId, r.orderLineId, r.quantity]) },
    { file: "purchasing/payables.csv", header: ["id", "supplier_id", "purchase_order_id", "receipt_id", "amount_minor", "received_on", "due_on"],
      page: async (after) => (await client.supplierPayable.findMany(base(after))).map((r) => [r.id, r.supplierId, r.purchaseOrderId, r.receiptId, r.amountMinor, day(r.receivedOn), day(r.dueOn)]) },
    { file: "purchasing/payments.csv", header: ["id", "supplier_id", "amount_minor", "paid_on", "method", "reference", "created_by", "created_at"],
      page: async (after) => (await client.supplierPayment.findMany(base(after))).map((r) => [r.id, r.supplierId, r.amountMinor, day(r.paidOn), r.method, r.reference, r.createdBy, stamp(r.createdAt)]) },
    { file: "finance/remittance_imports.csv", header: ["id", "account_id", "file_sha256", "rows", "imported_by", "imported_at"],
      page: async (after) => (await client.financeRemittanceImport.findMany(base(after))).map((r) => [r.id, r.accountId, r.digest, r.rowCount, r.actorId, stamp(r.importedAt)]) },
    { file: "finance/remittances.csv", header: ["id", "import_id", "account_id", "provider", "batch_reference", "payout_reference", "payout_date", "currency", "net_minor"],
      page: async (after) => (await client.financeRemittance.findMany(base(after))).map((r) => [r.id, r.importId, r.accountId, r.provider, r.batchReference, r.payoutReference ?? "", day(r.payoutDate), r.currency, r.netMinor]) },
    { file: "finance/remittance_rows.csv", header: ["id", "remittance_id", "row_reference", "source_line", "tracking_number", "collected_minor", "freight_minor", "fees_minor", "income_withholding_minor", "sales_withholding_minor", "service_tax_minor", "adjustment_minor", "net_minor"],
      page: async (after) => (await client.financeRemittanceRow.findMany(base(after))).map((r) => [r.id, r.remittanceId, r.rowReference, r.sourceLine, r.trackingNumber, r.collectedMinor, r.freightMinor, r.feesMinor, r.incomeWithholdingMinor, r.salesWithholdingMinor, r.serviceTaxMinor, r.adjustmentMinor, r.netMinor]) },
    { file: "finance/bank_imports.csv", header: ["id", "bank_label", "file_sha256", "rows", "imported_by", "imported_at"],
      page: async (after) => (await client.financeBankImport.findMany(base(after))).map((r) => [r.id, r.bankLabel, r.digest, r.rowCount, r.actorId, stamp(r.importedAt)]) },
    { file: "finance/bank_credits.csv", header: ["id", "import_id", "bank_label", "credit_reference", "payout_reference", "source_line", "booked_date", "currency", "amount_minor"],
      page: async (after) => (await client.financeBankCredit.findMany(base(after))).map((r) => [r.id, r.importId, r.bankLabel, r.creditReference, r.payoutReference ?? "", r.sourceLine, day(r.bookedDate), r.currency, r.amountMinor]) },
    { file: "finance/allocations.csv", header: ["id", "remittance_id", "bank_credit_id", "amount_minor", "method", "note", "request_key", "created_by", "created_at", "reversed_at", "reversed_by", "reversal_reason"],
      page: async (after) => (await client.financeAllocation.findMany(base(after))).map((r) => [r.id, r.remittanceId, r.bankCreditId, r.amountMinor, r.method, r.note, r.requestKey, r.actorId, stamp(r.createdAt), stamp(r.reversedAt), r.reversedBy ?? "", r.reversalReason ?? ""]) },
  ];
}

/**
 * One ZIP of every record the app keeps for a shop, as CSV plus a manifest with row counts and SHA-256 digests.
 * Every table is read inside one repeatable-read transaction, so the files agree with each other even while the shop is busy.
 */
export async function buildShopExport(shop: string, now = new Date()) {
  return db.$transaction(async (tx) => {
    const files: { name: string; data: Uint8Array }[] = [];
    const manifest: { file: string; rows: number; sha256: string }[] = [];
    let totalRows = 0;
    for (const table of exportTables(shop, tx)) {
      const rows: Row[] = [];
      let after: string | null = null;
      for (;;) {
        const page: Row[] = await table.page(after);
        rows.push(...page);
        totalRows += page.length;
        if (rows.length > maxRowsPerTable || totalRows > maxTotalRows) throw new ExportRefusedError(exportTooLargeMessage, 413);
        if (page.length < pageSize) break;
        after = String(page[page.length - 1][0]);
      }
      const data = Buffer.from(safeCsv([table.header, ...rows]), "utf8");
      files.push({ name: table.file, data });
      manifest.push({ file: table.file, rows: rows.length, sha256: createHash("sha256").update(data).digest("hex") });
    }
    const manifestBytes = Buffer.from(JSON.stringify({
      shop, generatedAt: now.toISOString(), currency: "PKR", amounts: "integer minor units (paisa)", files: manifest,
      notes: "Receipt attachments are not included; attachments.csv lists their ids and SHA-256 digests. Courier credentials are never exported.",
    }, null, 2), "utf8");
    files.unshift({ name: "manifest.json", data: manifestBytes });
    return { zip: buildZip(files, now), manifest };
  }, { isolationLevel: "RepeatableRead", timeout: 120_000, maxWait: 10_000 });
}

/** Route entry point: one export per shop per minute, and only explicit, safe messages leave the service. */
export async function buildShopExportThrottled(shop: string, now = new Date()) {
  const decision = await hitRateLimit({ scope: "export-all", key: bucketKey("export-all", shop), shop, limit: 1, windowMs: 60_000 }, now);
  if (!decision.allowed) throw new ExportRefusedError(`An export was just started. Try again in ${decision.retryAfterSeconds} seconds.`, 429);
  try {
    return await buildShopExport(shop, now);
  } catch (error) {
    if (error instanceof ExportRefusedError) throw error;
    console.error(`Shop export failed. error=${error instanceof Error ? error.name : "UnknownError"}`);
    throw new ExportRefusedError("The export could not be built. Try again in a few minutes.", 500);
  }
}
