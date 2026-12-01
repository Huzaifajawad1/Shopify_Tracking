CREATE TABLE "TrackingBrand" (
    "shop" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "logoUrl" TEXT,
    "primaryColor" TEXT NOT NULL DEFAULT '#315d47',
    "supportWhatsapp" TEXT,
    "supportEmail" TEXT,
    "message" TEXT NOT NULL DEFAULT '',
    "showCourierName" BOOLEAN NOT NULL DEFAULT true,
    "showTimeline" BOOLEAN NOT NULL DEFAULT true,
    "upsellUrl" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrackingBrand_pkey" PRIMARY KEY ("shop"),
    CONSTRAINT "TrackingBrand_primaryColor_hex" CHECK ("primaryColor" ~ '^#[0-9a-fA-F]{6}$'),
    CONSTRAINT "TrackingBrand_message_length" CHECK (char_length("message") <= 280),
    CONSTRAINT "TrackingBrand_logoUrl_https" CHECK ("logoUrl" IS NULL OR "logoUrl" LIKE 'https://%'),
    CONSTRAINT "TrackingBrand_upsellUrl_https" CHECK ("upsellUrl" IS NULL OR "upsellUrl" LIKE 'https://%')
);
