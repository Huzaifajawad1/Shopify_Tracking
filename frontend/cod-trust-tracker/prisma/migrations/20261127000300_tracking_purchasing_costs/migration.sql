-- CreateEnum
CREATE TYPE "PurchaseOrderStatus" AS ENUM ('OPEN', 'PARTIAL', 'RECEIVED', 'CANCELLED');

-- CreateTable
CREATE TABLE "SkuUnitCost" (
    "shop" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "unitCostMinor" BIGINT NOT NULL,
    "actorId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceDigest" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SkuUnitCost_pkey" PRIMARY KEY ("shop","sku","currency","effectiveDate")
);

-- CreateTable
CREATE TABLE "Supplier" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrder" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "locationName" TEXT NOT NULL,
    "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'OPEN',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrderLine" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemLabel" TEXT NOT NULL,
    "ordered" INTEGER NOT NULL,
    "received" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PurchaseOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseReceipt" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "receivedBy" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseReceiptLine" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "PurchaseReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrackingShare" (
    "shop" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrackingShare_pkey" PRIMARY KEY ("shop","shipmentId")
);

-- CreateIndex
CREATE INDEX "SkuUnitCost_shop_updatedAt_idx" ON "SkuUnitCost"("shop", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_shop_id_key" ON "Supplier"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_shop_nameKey_key" ON "Supplier"("shop", "nameKey");

-- CreateIndex
CREATE INDEX "PurchaseOrder_shop_createdAt_id_idx" ON "PurchaseOrder"("shop", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrder_shop_id_key" ON "PurchaseOrder"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrder_shop_reference_key" ON "PurchaseOrder"("shop", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrderLine_shop_purchaseOrderId_id_key" ON "PurchaseOrderLine"("shop", "purchaseOrderId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrderLine_shop_purchaseOrderId_itemId_key" ON "PurchaseOrderLine"("shop", "purchaseOrderId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseReceipt_shop_purchaseOrderId_id_key" ON "PurchaseReceipt"("shop", "purchaseOrderId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseReceipt_shop_purchaseOrderId_reference_key" ON "PurchaseReceipt"("shop", "purchaseOrderId", "reference");

-- CreateIndex
CREATE INDEX "PurchaseReceiptLine_shop_purchaseOrderId_orderLineId_idx" ON "PurchaseReceiptLine"("shop", "purchaseOrderId", "orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseReceiptLine_shop_purchaseOrderId_receiptId_orderLin_key" ON "PurchaseReceiptLine"("shop", "purchaseOrderId", "receiptId", "orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "TrackingShare_digest_key" ON "TrackingShare"("digest");

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_shop_supplierId_fkey" FOREIGN KEY ("shop", "supplierId") REFERENCES "Supplier"("shop", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_shop_purchaseOrderId_fkey" FOREIGN KEY ("shop", "purchaseOrderId") REFERENCES "PurchaseOrder"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseReceipt" ADD CONSTRAINT "PurchaseReceipt_shop_purchaseOrderId_fkey" FOREIGN KEY ("shop", "purchaseOrderId") REFERENCES "PurchaseOrder"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseReceiptLine" ADD CONSTRAINT "PurchaseReceiptLine_shop_purchaseOrderId_receiptId_fkey" FOREIGN KEY ("shop", "purchaseOrderId", "receiptId") REFERENCES "PurchaseReceipt"("shop", "purchaseOrderId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseReceiptLine" ADD CONSTRAINT "PurchaseReceiptLine_shop_purchaseOrderId_orderLineId_fkey" FOREIGN KEY ("shop", "purchaseOrderId", "orderLineId") REFERENCES "PurchaseOrderLine"("shop", "purchaseOrderId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackingShare" ADD CONSTRAINT "TrackingShare_shop_shipmentId_fkey" FOREIGN KEY ("shop", "shipmentId") REFERENCES "Shipment"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

