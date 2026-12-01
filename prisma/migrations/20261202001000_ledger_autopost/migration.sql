-- Auto-posting of courier COD receivables and settlements into the khata.
ALTER TYPE "LedgerSourceType" ADD VALUE 'SHIPMENT_COD';
ALTER TYPE "LedgerSourceType" ADD VALUE 'COURIER_REMITTANCE_ROW';

-- A courier party is created on demand, one per courier account. Buyers never become parties.
ALTER TABLE "LedgerParty" ADD COLUMN "courierAccountId" TEXT;
CREATE UNIQUE INDEX "LedgerParty_shop_courierAccountId_key" ON "LedgerParty"("shop", "courierAccountId");

-- CreateTable
CREATE TABLE "LedgerSetting" (
    "shop" TEXT NOT NULL,
    "reversalApprovalMinor" BIGINT,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LedgerSetting_pkey" PRIMARY KEY ("shop")
);

ALTER TABLE "LedgerSetting" ADD CONSTRAINT "LedgerSetting_reversalApprovalMinor_positive" CHECK ("reversalApprovalMinor" IS NULL OR "reversalApprovalMinor" > 0);
