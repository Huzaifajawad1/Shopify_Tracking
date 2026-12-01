CREATE TABLE "BookingPreference" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "weightGrams" INTEGER,
    "pieces" INTEGER,
    "serviceType" TEXT,
    "codOverrideMinor" BIGINT,
    "codOverrideReason" TEXT,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BookingPreference_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BookingEditAudit" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "reason" TEXT,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingEditAudit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BookingRebookLink" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "previousAttemptId" TEXT,
    "previousTracking" TEXT,
    "accountId" TEXT NOT NULL,
    "newIdempotencyKey" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingRebookLink_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AccountFulfilmentSetting" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "fulfilMode" TEXT NOT NULL DEFAULT 'ALL',
    "notifyCustomer" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountFulfilmentSetting_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BookingPreference_shop_orderId_key" ON "BookingPreference"("shop", "orderId");
CREATE INDEX "BookingEditAudit_shop_orderId_createdAt_idx" ON "BookingEditAudit"("shop", "orderId", "createdAt");
CREATE UNIQUE INDEX "BookingRebookLink_shop_newIdempotencyKey_key" ON "BookingRebookLink"("shop", "newIdempotencyKey");
CREATE INDEX "BookingRebookLink_shop_orderId_createdAt_idx" ON "BookingRebookLink"("shop", "orderId", "createdAt");
CREATE UNIQUE INDEX "AccountFulfilmentSetting_shop_accountId_key" ON "AccountFulfilmentSetting"("shop", "accountId");
