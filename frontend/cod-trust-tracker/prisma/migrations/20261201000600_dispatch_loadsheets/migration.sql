-- CreateTable
CREATE TABLE "LabelSettings" (
    "shop" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'A4_4UP',
    "showLogo" BOOLEAN NOT NULL DEFAULT false,
    "logoUrl" TEXT NOT NULL DEFAULT '',
    "showProductList" BOOLEAN NOT NULL DEFAULT true,
    "showOrderNote" BOOLEAN NOT NULL DEFAULT false,
    "showCodBig" BOOLEAN NOT NULL DEFAULT true,
    "showShipperPhone" BOOLEAN NOT NULL DEFAULT true,
    "footerText" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabelSettings_pkey" PRIMARY KEY ("shop")
);

-- CreateTable
CREATE TABLE "LoadsheetCounter" (
    "shop" TEXT NOT NULL,
    "last" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LoadsheetCounter_pkey" PRIMARY KEY ("shop")
);

-- CreateTable
CREATE TABLE "Loadsheet" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "handedOverTo" TEXT,
    "note" TEXT,

    CONSTRAINT "Loadsheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoadsheetItem" (
    "shop" TEXT NOT NULL,
    "loadsheetId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "codMinor" BIGINT NOT NULL,
    "pieces" INTEGER NOT NULL,
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scannedBy" TEXT NOT NULL,

    CONSTRAINT "LoadsheetItem_pkey" PRIMARY KEY ("shop","loadsheetId","shipmentId")
);

-- CreateTable
CREATE TABLE "CourierCsvTemplate" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "columns" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierCsvTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Loadsheet_shop_accountId_closedAt_idx" ON "Loadsheet"("shop", "accountId", "closedAt");

-- CreateIndex
CREATE INDEX "Loadsheet_shop_createdAt_idx" ON "Loadsheet"("shop", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Loadsheet_shop_id_key" ON "Loadsheet"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Loadsheet_shop_number_key" ON "Loadsheet"("shop", "number");

-- CreateIndex
CREATE INDEX "LoadsheetItem_shop_loadsheetId_scannedAt_idx" ON "LoadsheetItem"("shop", "loadsheetId", "scannedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LoadsheetItem_shop_shipmentId_key" ON "LoadsheetItem"("shop", "shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "LoadsheetItem_shop_loadsheetId_trackingNumber_key" ON "LoadsheetItem"("shop", "loadsheetId", "trackingNumber");

-- CreateIndex
CREATE INDEX "CourierCsvTemplate_shop_idx" ON "CourierCsvTemplate"("shop");

-- CreateIndex
CREATE UNIQUE INDEX "CourierCsvTemplate_shop_provider_name_key" ON "CourierCsvTemplate"("shop", "provider", "name");


-- At most one open loadsheet per courier account, so concurrent "open" requests converge.
CREATE UNIQUE INDEX "Loadsheet_one_open_per_account" ON "Loadsheet"("shop", "accountId") WHERE "closedAt" IS NULL;
