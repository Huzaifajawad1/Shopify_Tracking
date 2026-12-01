CREATE TABLE "RateLimitBucket" (
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "shop" TEXT,
    "count" INTEGER NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "RateLimitBucket_expiresAt_idx" ON "RateLimitBucket"("expiresAt");
CREATE INDEX "RateLimitBucket_shop_idx" ON "RateLimitBucket"("shop");

ALTER TABLE "TrackingBrand" ADD COLUMN "lookupEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TrackingBrand" ADD COLUMN "lookupSlug" TEXT;
CREATE UNIQUE INDEX "TrackingBrand_lookupSlug_key" ON "TrackingBrand"("lookupSlug");
