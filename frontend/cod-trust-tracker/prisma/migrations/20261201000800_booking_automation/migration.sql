CREATE TABLE "CourierCityCache" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "cityCode" TEXT NOT NULL,
    "cityName" TEXT NOT NULL,
    "normalized" TEXT NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CourierCityCache_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CourierCityAlias" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "fromNormalized" TEXT NOT NULL,
    "cityCode" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CourierCityAlias_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BookingRule" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "priority" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL,
    "conditions" JSONB NOT NULL,
    "accountId" TEXT NOT NULL,
    "autoBook" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BookingRule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BookingAutomationSettings" (
    "shop" TEXT NOT NULL,
    "autoBookEnabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BookingAutomationSettings_pkey" PRIMARY KEY ("shop")
);

CREATE TABLE "BookingAccountOption" (
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "tagOrders" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BookingAccountOption_pkey" PRIMARY KEY ("shop", "accountId")
);

CREATE TABLE "BookingLogEntry" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "orderId" TEXT,
    "accountId" TEXT,
    "shipmentId" TEXT,
    "trackingNumber" TEXT,
    "message" TEXT NOT NULL,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BookingLogEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CourierCityCache_shop_accountId_cityCode_key" ON "CourierCityCache"("shop", "accountId", "cityCode");
CREATE INDEX "CourierCityCache_shop_accountId_normalized_idx" ON "CourierCityCache"("shop", "accountId", "normalized");
CREATE UNIQUE INDEX "CourierCityAlias_shop_accountId_fromNormalized_key" ON "CourierCityAlias"("shop", "accountId", "fromNormalized");
CREATE INDEX "BookingRule_shop_priority_idx" ON "BookingRule"("shop", "priority");
CREATE INDEX "BookingLogEntry_shop_createdAt_idx" ON "BookingLogEntry"("shop", "createdAt");
CREATE INDEX "BookingLogEntry_shop_kind_createdAt_idx" ON "BookingLogEntry"("shop", "kind", "createdAt");

-- New worker job kinds. The existing partial index "CourierJob_one_open_refresh_per_shop" already
-- allows one open job per shop and kind for every kind other than BOOK.
ALTER TABLE "CourierJob" DROP CONSTRAINT "CourierJob_kind_check";
ALTER TABLE "CourierJob" ADD CONSTRAINT "CourierJob_kind_check"
  CHECK ("kind" IN ('BOOK', 'TRACK_REFRESH', 'PAYMENT_REFRESH', 'CITY_REFRESH', 'AUTO_BOOK_SWEEP'));
