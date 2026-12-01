-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN "paymentTermsDays" INTEGER;
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "unitCostMinor" BIGINT, ADD COLUMN "sku" TEXT;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_unitCost_nonnegative" CHECK ("unitCostMinor" IS NULL OR "unitCostMinor" >= 0);
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_terms_range" CHECK ("paymentTermsDays" IS NULL OR ("paymentTermsDays" >= 0 AND "paymentTermsDays" <= 365));

-- CreateTable
CREATE TABLE "SupplierPayable" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "dueOn" DATE,
    "receivedOn" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierPayable_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SupplierPayable_amount_positive" CHECK ("amountMinor" > 0)
);

-- CreateTable
CREATE TABLE "SupplierPayment" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "paidOn" DATE NOT NULL,
    "method" "CashAccount" NOT NULL,
    "reference" TEXT NOT NULL DEFAULT '',
    "nonce" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierPayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SupplierPayment_amount_positive" CHECK ("amountMinor" > 0)
);

-- CreateTable
CREATE TABLE "StockReorderSetting" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "leadTimeDays" INTEGER NOT NULL,

    CONSTRAINT "StockReorderSetting_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StockReorderSetting_lead_range" CHECK ("leadTimeDays" >= 0 AND "leadTimeDays" <= 365)
);

-- CreateTable
CREATE TABLE "ExpenseCategory" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "occurredOn" DATE NOT NULL,
    "account" "CashAccount" NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "nonce" TEXT,
    "recurringId" TEXT,
    "period" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Expense_amount_positive" CHECK ("amountMinor" > 0)
);

-- CreateTable
CREATE TABLE "ExpenseAttachment" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseAttachment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExpenseAttachment_size_limit" CHECK ("byteSize" > 0 AND "byteSize" <= 2097152)
);

-- CreateTable
CREATE TABLE "RecurringExpense" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "account" "CashAccount" NOT NULL,
    "dayOfMonth" INTEGER NOT NULL,
    "startMonth" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "endedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecurringExpense_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RecurringExpense_amount_positive" CHECK ("amountMinor" > 0),
    CONSTRAINT "RecurringExpense_day_range" CHECK ("dayOfMonth" >= 1 AND "dayOfMonth" <= 28)
);

-- CreateIndex
CREATE UNIQUE INDEX "SupplierPayable_shop_receiptId_key" ON "SupplierPayable"("shop", "receiptId");
CREATE INDEX "SupplierPayable_shop_supplierId_receivedOn_idx" ON "SupplierPayable"("shop", "supplierId", "receivedOn");
CREATE UNIQUE INDEX "SupplierPayment_shop_nonce_key" ON "SupplierPayment"("shop", "nonce");
CREATE INDEX "SupplierPayment_shop_supplierId_paidOn_idx" ON "SupplierPayment"("shop", "supplierId", "paidOn");
CREATE UNIQUE INDEX "StockReorderSetting_shop_itemId_locationId_key" ON "StockReorderSetting"("shop", "itemId", "locationId");
CREATE UNIQUE INDEX "ExpenseCategory_shop_id_key" ON "ExpenseCategory"("shop", "id");
CREATE UNIQUE INDEX "ExpenseCategory_shop_nameKey_key" ON "ExpenseCategory"("shop", "nameKey");
CREATE UNIQUE INDEX "Expense_shop_id_key" ON "Expense"("shop", "id");
CREATE UNIQUE INDEX "Expense_shop_nonce_key" ON "Expense"("shop", "nonce");
CREATE UNIQUE INDEX "Expense_shop_recurringId_period_key" ON "Expense"("shop", "recurringId", "period");
CREATE INDEX "Expense_shop_occurredOn_idx" ON "Expense"("shop", "occurredOn");
CREATE INDEX "Expense_shop_categoryId_occurredOn_idx" ON "Expense"("shop", "categoryId", "occurredOn");
CREATE UNIQUE INDEX "ExpenseAttachment_shop_expenseId_key" ON "ExpenseAttachment"("shop", "expenseId");
CREATE INDEX "RecurringExpense_shop_endedAt_idx" ON "RecurringExpense"("shop", "endedAt");
