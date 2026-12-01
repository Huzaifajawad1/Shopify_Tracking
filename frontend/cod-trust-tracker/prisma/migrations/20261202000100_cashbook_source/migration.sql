-- Rider cash is not courier remittance: keep its own category so remittance reconciliation stays clean.
ALTER TYPE "CashCategory" ADD VALUE 'RIDER_HANDOVER' BEFORE 'SUPPLIER_PAYMENT';

-- Idempotent cash book postings from other modules (for example rider cash handovers).
-- Nullable, so existing rows and manual entries are unaffected. Inserts only; the append-only trigger is unchanged.
ALTER TABLE "CashbookEntry" ADD COLUMN "sourceType" TEXT;
ALTER TABLE "CashbookEntry" ADD COLUMN "sourceId" TEXT;

-- Postgres treats NULLs as distinct, so manual entries (both NULL) never collide.
CREATE UNIQUE INDEX "CashbookEntry_shop_sourceType_sourceId_key" ON "CashbookEntry"("shop", "sourceType", "sourceId");
