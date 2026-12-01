-- CreateTable
CREATE TABLE "Rider" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phoneHint" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Rider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiderAccessToken" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RiderAccessToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiderCounter" (
    "shop" TEXT NOT NULL,
    "next" INTEGER NOT NULL,

    CONSTRAINT "RiderCounter_pkey" PRIMARY KEY ("shop")
);

-- CreateTable
CREATE TABLE "RiderAssignment" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assignedBy" TEXT NOT NULL,
    "codExpectedMinor" BIGINT NOT NULL,
    "codCollectedMinor" BIGINT,
    "collectedAt" TIMESTAMP(3),
    "shortfallReason" TEXT,
    "deliveredAt" TIMESTAMP(3),

    CONSTRAINT "RiderAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiderActionLog" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "reason" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RiderActionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiderCashHandover" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "receivedBy" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT NOT NULL DEFAULT '',
    "nonce" TEXT NOT NULL,

    CONSTRAINT "RiderCashHandover_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Rider_shop_id_key" ON "Rider"("shop", "id");
CREATE INDEX "Rider_shop_active_idx" ON "Rider"("shop", "active");
CREATE UNIQUE INDEX "RiderAccessToken_tokenHash_key" ON "RiderAccessToken"("tokenHash");
CREATE INDEX "RiderAccessToken_shop_riderId_createdAt_idx" ON "RiderAccessToken"("shop", "riderId", "createdAt");
CREATE UNIQUE INDEX "RiderAssignment_shop_shipmentId_key" ON "RiderAssignment"("shop", "shipmentId");
CREATE UNIQUE INDEX "RiderAssignment_shop_id_key" ON "RiderAssignment"("shop", "id");
CREATE INDEX "RiderAssignment_shop_riderId_deliveredAt_idx" ON "RiderAssignment"("shop", "riderId", "deliveredAt");
CREATE UNIQUE INDEX "RiderActionLog_shop_shipmentId_action_nonce_key" ON "RiderActionLog"("shop", "shipmentId", "action", "nonce");
CREATE INDEX "RiderActionLog_shop_assignmentId_createdAt_idx" ON "RiderActionLog"("shop", "assignmentId", "createdAt");
CREATE UNIQUE INDEX "RiderCashHandover_shop_nonce_key" ON "RiderCashHandover"("shop", "nonce");
CREATE INDEX "RiderCashHandover_shop_riderId_receivedAt_idx" ON "RiderCashHandover"("shop", "riderId", "receivedAt");

-- Money is stored in integer minor units.
ALTER TABLE "RiderAssignment" ADD CONSTRAINT "RiderAssignment_cod_nonnegative" CHECK ("codExpectedMinor" >= 0 AND ("codCollectedMinor" IS NULL OR "codCollectedMinor" >= 0));
ALTER TABLE "RiderCashHandover" ADD CONSTRAINT "RiderCashHandover_amountMinor_positive" CHECK ("amountMinor" > 0);
ALTER TABLE "RiderAccessToken" ADD CONSTRAINT "RiderAccessToken_expiry_after_creation" CHECK ("expiresAt" > "createdAt");
