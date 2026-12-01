-- CreateTable
CREATE TABLE "FinanceClose" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "from" DATE NOT NULL,
    "to" DATE NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "actorId" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "totals" JSONB NOT NULL,
    "ledgerDigest" TEXT NOT NULL,
    "snapshotCsv" TEXT NOT NULL,
    "snapshotDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceClose_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FinanceClose_shop_createdAt_idx" ON "FinanceClose"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "FinanceClose_shop_currency_from_to_idx" ON "FinanceClose"("shop", "currency", "from", "to");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceClose_shop_requestKey_key" ON "FinanceClose"("shop", "requestKey");

