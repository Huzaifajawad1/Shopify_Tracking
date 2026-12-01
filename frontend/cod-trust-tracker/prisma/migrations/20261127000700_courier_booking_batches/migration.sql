CREATE TABLE "CourierBookingBatch" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "releasedBy" TEXT,
    "releaseReason" TEXT,
    CONSTRAINT "CourierBookingBatch_pkey" PRIMARY KEY ("shop","id")
);

CREATE TABLE "CourierBookingOrder" (
    "shop" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "reservedOrderId" TEXT,
    "bookingReference" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "orderValueMinor" BIGINT NOT NULL,
    "orderName" TEXT NOT NULL,
    "destinationCity" TEXT,
    "paymentMethod" TEXT NOT NULL,
    "paymentStatus" TEXT NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "shipmentId" TEXT,
    CONSTRAINT "CourierBookingOrder_pkey" PRIMARY KEY ("shop","batchId","orderId"),
    CONSTRAINT "CourierBookingOrder_reserved_order_check" CHECK ("reservedOrderId" IS NULL OR "reservedOrderId" = "orderId"),
    CONSTRAINT "CourierBookingOrder_reserved_state_check" CHECK (("reservedOrderId" IS NULL) = ("resolvedAt" IS NOT NULL))
);

CREATE UNIQUE INDEX "CourierBookingBatch_shop_id_accountId_key" ON "CourierBookingBatch"("shop", "id", "accountId");
CREATE INDEX "CourierBookingBatch_shop_createdAt_idx" ON "CourierBookingBatch"("shop", "createdAt");
CREATE UNIQUE INDEX "CourierBookingOrder_shop_reservedOrderId_key" ON "CourierBookingOrder"("shop", "reservedOrderId");
CREATE INDEX "CourierBookingOrder_shop_orderId_idx" ON "CourierBookingOrder"("shop", "orderId");

ALTER TABLE "CourierBookingBatch" ADD CONSTRAINT "CourierBookingBatch_shop_accountId_provider_fkey" FOREIGN KEY ("shop", "accountId", "provider") REFERENCES "CourierAccount"("shop", "id", "provider") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierBookingOrder" ADD CONSTRAINT "CourierBookingOrder_shop_batchId_accountId_fkey" FOREIGN KEY ("shop", "batchId", "accountId") REFERENCES "CourierBookingBatch"("shop", "id", "accountId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierBookingOrder" ADD CONSTRAINT "CourierBookingOrder_shop_orderId_fkey" FOREIGN KEY ("shop", "orderId") REFERENCES "MerchantOrder"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierBookingOrder" ADD CONSTRAINT "CourierBookingOrder_shop_shipmentId_accountId_fkey" FOREIGN KEY ("shop", "shipmentId", "accountId") REFERENCES "Shipment"("shop", "id", "accountId") ON DELETE CASCADE ON UPDATE CASCADE;
