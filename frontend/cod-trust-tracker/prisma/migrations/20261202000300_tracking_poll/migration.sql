-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN "lastPolledAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Shipment_shop_lastPolledAt_idx" ON "Shipment"("shop", "lastPolledAt");
