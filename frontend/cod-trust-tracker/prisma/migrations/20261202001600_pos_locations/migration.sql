-- Shopify sales channel and location per order. Nullable: orders synced before this migration show as unknown until refreshed.
ALTER TABLE "MerchantOrder" ADD COLUMN "channel" TEXT;
ALTER TABLE "MerchantOrder" ADD COLUMN "appName" TEXT;
ALTER TABLE "MerchantOrder" ADD COLUMN "locationId" TEXT;
ALTER TABLE "MerchantOrder" ADD COLUMN "locationName" TEXT;
ALTER TABLE "MerchantOrder" ADD COLUMN "refundedMinor" BIGINT;

-- Channel can be derived from the stored Shopify sourceName. Marketplace imports keep their own source and stay NULL.
UPDATE "MerchantOrder" SET "channel" = CASE
  WHEN lower("source") = 'pos' THEN 'POS'
  WHEN lower("source") = 'shopify_draft_order' THEN 'DRAFT'
  WHEN lower("source") IN ('web', 'shopify', 'online_store') THEN 'ONLINE_STORE'
  ELSE 'OTHER' END
WHERE "externalId" LIKE 'gid://shopify/Order/%';

CREATE INDEX "MerchantOrder_shop_channel_orderDate_idx" ON "MerchantOrder"("shop", "channel", "orderDate");
CREATE INDEX "MerchantOrder_shop_locationId_orderDate_idx" ON "MerchantOrder"("shop", "locationId", "orderDate");

CREATE TABLE "PosLocationSetting" (
    "shop" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "locationName" TEXT,
    "cashPostingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PosLocationSetting_pkey" PRIMARY KEY ("shop","locationId")
);
