CREATE TABLE "OrderRiskSettings" (
    "shop" TEXT NOT NULL,
    "duplicateWindowHours" INTEGER NOT NULL DEFAULT 48,
    "highRiskReturnRatio" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "minOrdersForRatio" INTEGER NOT NULL DEFAULT 2,
    "autoHoldHigh" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderRiskSettings_pkey" PRIMARY KEY ("shop"),
    CONSTRAINT "OrderRiskSettings_window_range" CHECK ("duplicateWindowHours" BETWEEN 1 AND 720),
    CONSTRAINT "OrderRiskSettings_ratio_range" CHECK ("highRiskReturnRatio" > 0 AND "highRiskReturnRatio" <= 1),
    CONSTRAINT "OrderRiskSettings_min_orders" CHECK ("minOrdersForRatio" BETWEEN 1 AND 100)
);

CREATE TABLE "OrderRiskProfile" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "phoneRef" TEXT NOT NULL,
    "orders" INTEGER NOT NULL DEFAULT 0,
    "delivered" INTEGER NOT NULL DEFAULT 0,
    "returned" INTEGER NOT NULL DEFAULT 0,
    "cancelled" INTEGER NOT NULL DEFAULT 0,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderRiskProfile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrderRiskProfile_nonnegative" CHECK ("orders" >= 0 AND "delivered" >= 0 AND "returned" >= 0 AND "cancelled" >= 0)
);

CREATE TABLE "OrderRiskAssessment" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "level" TEXT NOT NULL,
    "reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "phoneRef" TEXT,
    "addressRef" TEXT,
    "duplicateOfOrderIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "holdRecommended" BOOLEAN NOT NULL DEFAULT false,
    "assessedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sourceRevision" TEXT NOT NULL,

    CONSTRAINT "OrderRiskAssessment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrderRiskAssessment_score_range" CHECK ("score" BETWEEN 0 AND 100),
    CONSTRAINT "OrderRiskAssessment_level" CHECK ("level" IN ('LOW', 'MEDIUM', 'HIGH'))
);

CREATE TABLE "OrderRiskBlock" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "phoneRef" TEXT NOT NULL,
    "phoneHint" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderRiskBlock_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OrderRiskProfile_shop_phoneRef_key" ON "OrderRiskProfile"("shop", "phoneRef");
CREATE INDEX "OrderRiskProfile_shop_lastSeenAt_idx" ON "OrderRiskProfile"("shop", "lastSeenAt");
CREATE UNIQUE INDEX "OrderRiskAssessment_shop_orderId_key" ON "OrderRiskAssessment"("shop", "orderId");
CREATE INDEX "OrderRiskAssessment_shop_assessedAt_idx" ON "OrderRiskAssessment"("shop", "assessedAt");
CREATE INDEX "OrderRiskAssessment_shop_level_assessedAt_idx" ON "OrderRiskAssessment"("shop", "level", "assessedAt");
CREATE INDEX "OrderRiskAssessment_shop_phoneRef_idx" ON "OrderRiskAssessment"("shop", "phoneRef");
CREATE INDEX "OrderRiskAssessment_shop_addressRef_idx" ON "OrderRiskAssessment"("shop", "addressRef");
CREATE UNIQUE INDEX "OrderRiskBlock_shop_phoneRef_key" ON "OrderRiskBlock"("shop", "phoneRef");
CREATE INDEX "OrderRiskBlock_shop_createdAt_idx" ON "OrderRiskBlock"("shop", "createdAt");
