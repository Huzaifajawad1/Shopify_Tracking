-- CreateTable
CREATE TABLE "CourierInvoice" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "grossCodMinor" BIGINT NOT NULL,
    "deliveryChargesMinor" BIGINT NOT NULL,
    "returnChargesMinor" BIGINT NOT NULL,
    "taxMinor" BIGINT NOT NULL,
    "otherDeductionsMinor" BIGINT NOT NULL,
    "netPayableMinor" BIGINT NOT NULL,
    "differenceMinor" BIGINT NOT NULL DEFAULT 0,
    "sourceChecksum" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "disputeNote" TEXT,
    "disputedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierInvoiceLine" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "shipmentId" TEXT,
    "orderName" TEXT,
    "codMinor" BIGINT NOT NULL,
    "deliveryChargeMinor" BIGINT NOT NULL,
    "returnChargeMinor" BIGINT NOT NULL,
    "taxMinor" BIGINT NOT NULL,
    "lineStatus" TEXT NOT NULL,
    "note" TEXT,
    "sourceLine" INTEGER NOT NULL,

    CONSTRAINT "CourierInvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierInvoicePayment" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "paidOn" DATE NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "reference" TEXT NOT NULL,
    "bankTransactionId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierInvoicePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CourierInvoice_shop_id_key" ON "CourierInvoice"("shop", "id");
CREATE UNIQUE INDEX "CourierInvoice_shop_accountId_invoiceNumber_key" ON "CourierInvoice"("shop", "accountId", "invoiceNumber");
CREATE INDEX "CourierInvoice_shop_accountId_status_idx" ON "CourierInvoice"("shop", "accountId", "status");
CREATE INDEX "CourierInvoice_shop_periodEnd_idx" ON "CourierInvoice"("shop", "periodEnd");

CREATE UNIQUE INDEX "CourierInvoiceLine_shop_invoiceId_trackingNumber_key" ON "CourierInvoiceLine"("shop", "invoiceId", "trackingNumber");
CREATE INDEX "CourierInvoiceLine_shop_accountId_trackingNumber_idx" ON "CourierInvoiceLine"("shop", "accountId", "trackingNumber");
CREATE INDEX "CourierInvoiceLine_shop_lineStatus_idx" ON "CourierInvoiceLine"("shop", "lineStatus");

CREATE UNIQUE INDEX "CourierInvoicePayment_shop_invoiceId_reference_key" ON "CourierInvoicePayment"("shop", "invoiceId", "reference");
CREATE INDEX "CourierInvoicePayment_shop_bankTransactionId_idx" ON "CourierInvoicePayment"("shop", "bankTransactionId");

-- AddForeignKey
ALTER TABLE "CourierInvoiceLine" ADD CONSTRAINT "CourierInvoiceLine_shop_invoiceId_fkey" FOREIGN KEY ("shop", "invoiceId") REFERENCES "CourierInvoice"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierInvoicePayment" ADD CONSTRAINT "CourierInvoicePayment_shop_invoiceId_fkey" FOREIGN KEY ("shop", "invoiceId") REFERENCES "CourierInvoice"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;
