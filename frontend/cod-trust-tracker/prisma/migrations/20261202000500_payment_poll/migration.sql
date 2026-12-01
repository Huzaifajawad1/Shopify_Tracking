-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN "lastPaymentPolledAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Shipment_shop_lastPaymentPolledAt_idx" ON "Shipment"("shop", "lastPaymentPolledAt");
