-- CreateEnum
CREATE TYPE "LedgerPartyKind" AS ENUM ('CUSTOMER', 'SUPPLIER', 'COURIER', 'OTHER');

-- CreateEnum
CREATE TYPE "LedgerDirection" AS ENUM ('GAVE', 'GOT');

-- CreateEnum
CREATE TYPE "LedgerMethod" AS ENUM ('CASH', 'BANK', 'COD_REMITTANCE', 'JAZZCASH', 'EASYPAISA', 'CHEQUE', 'OTHER');

-- CreateEnum
CREATE TYPE "LedgerSourceType" AS ENUM ('MANUAL', 'PURCHASE_RECEIPT', 'ORDER', 'REVERSAL');

-- CreateEnum
CREATE TYPE "CashAccount" AS ENUM ('CASH', 'BANK', 'WALLET');

-- CreateEnum
CREATE TYPE "CashDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "CashCategory" AS ENUM ('OPENING', 'SALES', 'COURIER_REMITTANCE', 'SUPPLIER_PAYMENT', 'EXPENSE', 'OWNER_DRAW', 'OTHER');

-- CreateEnum
CREATE TYPE "LedgerReminderChannel" AS ENUM ('WA_LINK', 'WA_TEMPLATE');

-- CreateTable
CREATE TABLE "LedgerParty" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "kind" "LedgerPartyKind" NOT NULL,
    "displayName" TEXT NOT NULL,
    "phoneRef" TEXT,
    "phoneHint" TEXT,
    "whatsappOptIn" BOOLEAN NOT NULL DEFAULT false,
    "optInAt" TIMESTAMP(3),
    "optInBy" TEXT,
    "supplierId" TEXT,
    "creditLimitMinor" BIGINT,
    "notes" TEXT NOT NULL DEFAULT '',
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LedgerParty_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "direction" "LedgerDirection" NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'PKR',
    "occurredOn" DATE NOT NULL,
    "method" "LedgerMethod" NOT NULL DEFAULT 'OTHER',
    "reference" TEXT NOT NULL DEFAULT '',
    "sourceType" "LedgerSourceType" NOT NULL DEFAULT 'MANUAL',
    "sourceId" TEXT,
    "reversesEntryId" TEXT,
    "dueOn" DATE,
    "note" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashbookEntry" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "account" "CashAccount" NOT NULL,
    "direction" "CashDirection" NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "category" "CashCategory" NOT NULL,
    "occurredOn" DATE NOT NULL,
    "reference" TEXT NOT NULL DEFAULT '',
    "ledgerEntryId" TEXT,
    "openingKey" TEXT,
    "reversesId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashbookEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerReminder" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "channel" "LedgerReminderChannel" NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "sentBy" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerReminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LedgerParty_shop_archivedAt_displayName_idx" ON "LedgerParty"("shop", "archivedAt", "displayName");

-- CreateIndex
CREATE INDEX "LedgerParty_shop_supplierId_idx" ON "LedgerParty"("shop", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerParty_shop_id_key" ON "LedgerParty"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerParty_shop_kind_displayName_key" ON "LedgerParty"("shop", "kind", "displayName");

-- CreateIndex
CREATE INDEX "LedgerEntry_shop_partyId_occurredOn_createdAt_idx" ON "LedgerEntry"("shop", "partyId", "occurredOn", "createdAt");

-- CreateIndex
CREATE INDEX "LedgerEntry_shop_occurredOn_idx" ON "LedgerEntry"("shop", "occurredOn");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerEntry_shop_id_key" ON "LedgerEntry"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerEntry_shop_sourceType_sourceId_key" ON "LedgerEntry"("shop", "sourceType", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerEntry_shop_reversesEntryId_key" ON "LedgerEntry"("shop", "reversesEntryId");

-- CreateIndex
CREATE INDEX "CashbookEntry_shop_account_occurredOn_createdAt_idx" ON "CashbookEntry"("shop", "account", "occurredOn", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CashbookEntry_shop_id_key" ON "CashbookEntry"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CashbookEntry_shop_openingKey_key" ON "CashbookEntry"("shop", "openingKey");

-- CreateIndex
CREATE UNIQUE INDEX "CashbookEntry_shop_reversesId_key" ON "CashbookEntry"("shop", "reversesId");

-- CreateIndex
CREATE UNIQUE INDEX "CashbookEntry_shop_ledgerEntryId_key" ON "CashbookEntry"("shop", "ledgerEntryId");

-- CreateIndex
CREATE INDEX "LedgerReminder_shop_partyId_sentAt_idx" ON "LedgerReminder"("shop", "partyId", "sentAt");


-- Money is stored in positive integer minor units. Direction carries the sign.
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_amountMinor_positive" CHECK ("amountMinor" > 0);
ALTER TABLE "CashbookEntry" ADD CONSTRAINT "CashbookEntry_amountMinor_positive" CHECK ("amountMinor" > 0);
ALTER TABLE "LedgerReminder" ADD CONSTRAINT "LedgerReminder_amountMinor_positive" CHECK ("amountMinor" > 0);
ALTER TABLE "LedgerParty" ADD CONSTRAINT "LedgerParty_creditLimitMinor_positive" CHECK ("creditLimitMinor" IS NULL OR "creditLimitMinor" > 0);
-- Ledger and cash book rows are append-only: corrections are reversal entries, never edits or deletes.
CREATE FUNCTION "ledger_reject_change"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('ledger.allow_redaction', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only; record a reversal entry instead', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "LedgerEntry_append_only" BEFORE UPDATE OR DELETE ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION "ledger_reject_change"();
CREATE TRIGGER "CashbookEntry_append_only" BEFORE UPDATE OR DELETE ON "CashbookEntry"
  FOR EACH ROW EXECUTE FUNCTION "ledger_reject_change"();
