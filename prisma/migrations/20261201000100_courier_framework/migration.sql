ALTER TABLE "CourierAccount" ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "CourierAccount" ADD COLUMN "directBookingEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ShipperProfile" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "businessName" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "pickupAddress" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ShipperProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CourierBookingAttempt" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestChecksum" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "trackingNumber" TEXT,
    "errorMessage" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CourierBookingAttempt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CourierBookingAttempt_state_check" CHECK ("state" IN ('PENDING', 'BOOKED', 'FAILED', 'REVIEW'))
);

CREATE TABLE "CourierJob" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CourierJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CourierJob_kind_check" CHECK ("kind" IN ('BOOK', 'TRACK_REFRESH', 'PAYMENT_REFRESH')),
    CONSTRAINT "CourierJob_state_check" CHECK ("state" IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED'))
);

CREATE UNIQUE INDEX "ShipperProfile_shop_label_key" ON "ShipperProfile"("shop", "label");
CREATE INDEX "ShipperProfile_shop_idx" ON "ShipperProfile"("shop");
CREATE UNIQUE INDEX "CourierBookingAttempt_shop_idempotencyKey_key" ON "CourierBookingAttempt"("shop", "idempotencyKey");
CREATE INDEX "CourierBookingAttempt_shop_state_createdAt_idx" ON "CourierBookingAttempt"("shop", "state", "createdAt");
CREATE INDEX "CourierBookingAttempt_shop_orderId_idx" ON "CourierBookingAttempt"("shop", "orderId");
CREATE INDEX "CourierJob_state_runAfter_idx" ON "CourierJob"("state", "runAfter");
CREATE INDEX "CourierJob_shop_kind_state_idx" ON "CourierJob"("shop", "kind", "state");

-- One live attempt per order: a PENDING, REVIEW or BOOKED attempt blocks another booking request.
CREATE UNIQUE INDEX "CourierBookingAttempt_one_live_per_order"
  ON "CourierBookingAttempt"("shop", "orderId") WHERE "state" IN ('PENDING', 'REVIEW', 'BOOKED');
-- One default shipper profile per shop.
CREATE UNIQUE INDEX "ShipperProfile_one_default_per_shop" ON "ShipperProfile"("shop") WHERE "isDefault";
-- Only one queued or running tracking refresh per shop.
CREATE UNIQUE INDEX "CourierJob_one_open_refresh_per_shop"
  ON "CourierJob"("shop", "kind") WHERE "kind" <> 'BOOK' AND "state" IN ('QUEUED', 'RUNNING');
