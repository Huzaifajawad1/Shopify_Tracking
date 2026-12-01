-- Invoice-sourced ledger postings (one GAVE per issued invoice, reversed on void).
ALTER TYPE "LedgerSourceType" ADD VALUE 'INVOICE';

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'VOID');

-- CreateTable
CREATE TABLE "InvoiceCounter" (
    "shop" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "next" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "InvoiceCounter_pkey" PRIMARY KEY ("shop","year")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "year" INTEGER,
    "sequence" INTEGER,
    "number" TEXT,
    "issueDate" DATE,
    "dueOn" DATE,
    "notes" TEXT NOT NULL DEFAULT '',
    "fbrInvoiceNumber" TEXT NOT NULL DEFAULT '',
    "subtotalMinor" BIGINT NOT NULL,
    "taxMinor" BIGINT NOT NULL,
    "totalMinor" BIGINT NOT NULL,
    "ledgerEntryId" TEXT,
    "voidLedgerEntryId" TEXT,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "issuedAt" TIMESTAMP(3),
    "voidedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "issuedBy" TEXT,
    "voidedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceLine" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPriceMinor" BIGINT NOT NULL,
    "discountMinor" BIGINT NOT NULL DEFAULT 0,
    "taxRateBp" INTEGER NOT NULL DEFAULT 0,
    "netMinor" BIGINT NOT NULL,
    "taxMinor" BIGINT NOT NULL,

    CONSTRAINT "InvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementShare" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "fromDay" TEXT NOT NULL,
    "toDay" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastViewedAt" TIMESTAMP(3),
    "viewCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "StatementShare_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_shop_id_key" ON "Invoice"("shop", "id");
CREATE UNIQUE INDEX "Invoice_shop_number_key" ON "Invoice"("shop", "number");
CREATE UNIQUE INDEX "Invoice_shop_year_sequence_key" ON "Invoice"("shop", "year", "sequence");
CREATE INDEX "Invoice_shop_status_createdAt_idx" ON "Invoice"("shop", "status", "createdAt");
CREATE INDEX "Invoice_shop_partyId_idx" ON "Invoice"("shop", "partyId");
CREATE UNIQUE INDEX "InvoiceLine_invoiceId_position_key" ON "InvoiceLine"("invoiceId", "position");
CREATE INDEX "InvoiceLine_shop_invoiceId_idx" ON "InvoiceLine"("shop", "invoiceId");
CREATE UNIQUE INDEX "StatementShare_digest_key" ON "StatementShare"("digest");
CREATE INDEX "StatementShare_shop_partyId_createdAt_idx" ON "StatementShare"("shop", "partyId", "createdAt");

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Amounts must stay positive-sensible and an issued invoice must carry its number.
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_amounts_check" CHECK ("subtotalMinor" >= 0 AND "taxMinor" >= 0 AND "totalMinor" = "subtotalMinor" + "taxMinor");
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_number_check" CHECK (("status" = 'DRAFT') = ("number" IS NULL));
