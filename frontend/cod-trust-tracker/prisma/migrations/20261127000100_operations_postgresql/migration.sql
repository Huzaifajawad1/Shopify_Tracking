-- CreateEnum
CREATE TYPE "StoreRole" AS ENUM ('OWNER', 'OPERATIONS', 'WAREHOUSE', 'SUPPORT', 'FINANCE', 'VIEWER', 'PENDING');

-- CreateEnum
CREATE TYPE "ShopifyJobStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "MerchantOrder" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "totalMinor" BIGINT NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "paymentStatus" TEXT NOT NULL,
    "readiness" TEXT NOT NULL DEFAULT 'PENDING',
    "city" TEXT,
    "orderDate" TIMESTAMP(3) NOT NULL,
    "sourceUpdatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "gatewayNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fulfillmentStatus" TEXT,
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "MerchantOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderReviewEvent" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "previous" TEXT NOT NULL,
    "next" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderReviewEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MerchantOrderLine" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "variantId" TEXT,
    "title" TEXT NOT NULL,
    "sku" TEXT,
    "quantity" INTEGER NOT NULL,
    "currentQuantity" INTEGER NOT NULL,
    "unitPriceMinor" BIGINT NOT NULL,

    CONSTRAINT "MerchantOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommerceSettings" (
    "shop" TEXT NOT NULL,
    "codAliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "prepaidAliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "syncCursor" TEXT,
    "syncWindowStart" TIMESTAMP(3),
    "syncWindowEnd" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),

    CONSTRAINT "CommerceSettings_pkey" PRIMARY KEY ("shop")
);

-- CreateTable
CREATE TABLE "StockCorrection" (
    "shop" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "expected" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "failureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "StockCorrection_pkey" PRIMARY KEY ("shop","operationId")
);

-- CreateTable
CREATE TABLE "FinanceRemittanceImport" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceRemittanceImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceRemittance" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "batchReference" TEXT NOT NULL,
    "payoutReference" TEXT,
    "payoutDate" DATE NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "netMinor" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceRemittance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceRemittanceRow" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "remittanceId" TEXT NOT NULL,
    "rowReference" TEXT NOT NULL,
    "sourceLine" INTEGER NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "collectedMinor" BIGINT NOT NULL,
    "freightMinor" BIGINT NOT NULL,
    "feesMinor" BIGINT NOT NULL,
    "incomeWithholdingMinor" BIGINT NOT NULL,
    "salesWithholdingMinor" BIGINT NOT NULL,
    "serviceTaxMinor" BIGINT NOT NULL,
    "adjustmentMinor" BIGINT NOT NULL,
    "netMinor" BIGINT NOT NULL,

    CONSTRAINT "FinanceRemittanceRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceBankImport" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "bankLabel" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceBankImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceBankCredit" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "bankLabel" TEXT NOT NULL,
    "creditReference" TEXT NOT NULL,
    "payoutReference" TEXT,
    "sourceLine" INTEGER NOT NULL,
    "bookedDate" DATE NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceBankCredit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceAllocation" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "remittanceId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "bankCreditId" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "method" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedAt" TIMESTAMP(3),
    "reversedBy" TEXT,
    "reversalReason" TEXT,

    CONSTRAINT "FinanceAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceDispute" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "remittanceId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "openedBy" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,

    CONSTRAINT "FinanceDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceAudit" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierAccount" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "connectionStatus" TEXT NOT NULL DEFAULT 'MANUAL',
    "tokenCiphertext" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shipment" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "statusAt" TIMESTAMP(3) NOT NULL,
    "codMinor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "pieces" INTEGER NOT NULL DEFAULT 1,
    "dispatchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Shipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShipmentEvent" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "rawStatus" TEXT,
    "sourceReference" TEXT,
    "evidenceChecksum" TEXT,
    "note" TEXT,
    "actorId" TEXT,
    "applied" BOOLEAN NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShipmentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierPaymentObservation" (
    "shop" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "settledByProvider" BOOLEAN NOT NULL,
    "settlementDate" TEXT,
    "upfrontReference" TEXT,
    "reserveReference" TEXT,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierPaymentObservation_pkey" PRIMARY KEY ("shop","shipmentId","accountId")
);

-- CreateTable
CREATE TABLE "ReturnIntake" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'EXPECTED',
    "expectedPieces" INTEGER NOT NULL,
    "receivedPieces" INTEGER,
    "disposition" TEXT,
    "createdBy" TEXT NOT NULL,
    "receivedBy" TEXT,
    "inspectedBy" TEXT,
    "closedBy" TEXT,
    "reason" TEXT NOT NULL,
    "inspection" TEXT,
    "receivedAt" TIMESTAMP(3),
    "inspectedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnIntake_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" TIMESTAMP(3),
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "userScope" TEXT,
    "onlineExpiresIn" INTEGER,
    "refreshToken" TEXT,
    "refreshTokenExpires" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoreWorkspace" (
    "shop" TEXT NOT NULL,
    "displayName" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Karachi',
    "locale" TEXT NOT NULL DEFAULT 'en',
    "uninstalledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreWorkspace_pkey" PRIMARY KEY ("shop")
);

-- CreateTable
CREATE TABLE "StoreMember" (
    "shop" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "displayName" TEXT,
    "role" "StoreRole" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreMember_pkey" PRIMARY KEY ("shop","userId")
);

-- CreateTable
CREATE TABLE "ShopifyJob" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "status" "ShopifyJobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMP(3),
    "lockId" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopifyJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DataAccessRequest" (
    "shop" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "customerId" TEXT,
    "orderIds" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fulfilledAt" TIMESTAMP(3),

    CONSTRAINT "DataAccessRequest_pkey" PRIMARY KEY ("shop","requestId")
);

-- CreateTable
CREATE TABLE "RedactedOrder" (
    "shop" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RedactedOrder_pkey" PRIMARY KEY ("shop","externalId")
);

-- CreateTable
CREATE TABLE "SupportCase" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "openedBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppConnection" (
    "shop" TEXT NOT NULL,
    "phoneNumberId" TEXT NOT NULL,
    "graphVersion" TEXT NOT NULL,
    "templateName" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "usesOrderName" BOOLEAN NOT NULL DEFAULT false,
    "tokenCiphertext" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppConnection_pkey" PRIMARY KEY ("shop")
);

-- CreateTable
CREATE TABLE "WhatsAppDispatch" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "recipientKey" TEXT NOT NULL,
    "templateName" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SENDING',
    "providerMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppSuppression" (
    "shop" TEXT NOT NULL,
    "recipientKey" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppSuppression_pkey" PRIMARY KEY ("shop","recipientKey")
);

-- CreateIndex
CREATE INDEX "MerchantOrder_shop_orderDate_id_idx" ON "MerchantOrder"("shop", "orderDate", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantOrder_shop_externalId_key" ON "MerchantOrder"("shop", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantOrder_shop_id_key" ON "MerchantOrder"("shop", "id");

-- CreateIndex
CREATE INDEX "OrderReviewEvent_shop_orderId_createdAt_idx" ON "OrderReviewEvent"("shop", "orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantOrderLine_orderId_externalId_key" ON "MerchantOrderLine"("orderId", "externalId");

-- CreateIndex
CREATE INDEX "StockCorrection_shop_itemId_createdAt_idx" ON "StockCorrection"("shop", "itemId", "createdAt");

-- CreateIndex
CREATE INDEX "FinanceRemittanceImport_shop_importedAt_idx" ON "FinanceRemittanceImport"("shop", "importedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceRemittanceImport_shop_accountId_digest_key" ON "FinanceRemittanceImport"("shop", "accountId", "digest");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceRemittanceImport_shop_id_accountId_key" ON "FinanceRemittanceImport"("shop", "id", "accountId");

-- CreateIndex
CREATE INDEX "FinanceRemittance_shop_payoutDate_idx" ON "FinanceRemittance"("shop", "payoutDate");

-- CreateIndex
CREATE INDEX "FinanceRemittance_shop_currency_payoutReference_idx" ON "FinanceRemittance"("shop", "currency", "payoutReference");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceRemittance_shop_id_key" ON "FinanceRemittance"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceRemittance_shop_accountId_batchReference_key" ON "FinanceRemittance"("shop", "accountId", "batchReference");

-- CreateIndex
CREATE INDEX "FinanceRemittanceRow_shop_trackingNumber_idx" ON "FinanceRemittanceRow"("shop", "trackingNumber");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceRemittanceRow_remittanceId_rowReference_key" ON "FinanceRemittanceRow"("remittanceId", "rowReference");

-- CreateIndex
CREATE INDEX "FinanceBankImport_shop_importedAt_idx" ON "FinanceBankImport"("shop", "importedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceBankImport_shop_digest_key" ON "FinanceBankImport"("shop", "digest");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceBankImport_shop_id_bankLabel_key" ON "FinanceBankImport"("shop", "id", "bankLabel");

-- CreateIndex
CREATE INDEX "FinanceBankCredit_shop_bookedDate_idx" ON "FinanceBankCredit"("shop", "bookedDate");

-- CreateIndex
CREATE INDEX "FinanceBankCredit_shop_currency_payoutReference_idx" ON "FinanceBankCredit"("shop", "currency", "payoutReference");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceBankCredit_shop_id_key" ON "FinanceBankCredit"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceBankCredit_shop_bankLabel_creditReference_key" ON "FinanceBankCredit"("shop", "bankLabel", "creditReference");

-- CreateIndex
CREATE INDEX "FinanceAllocation_shop_remittanceId_reversedAt_idx" ON "FinanceAllocation"("shop", "remittanceId", "reversedAt");

-- CreateIndex
CREATE INDEX "FinanceAllocation_shop_bankCreditId_reversedAt_idx" ON "FinanceAllocation"("shop", "bankCreditId", "reversedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceAllocation_shop_requestKey_key" ON "FinanceAllocation"("shop", "requestKey");

-- CreateIndex
CREATE INDEX "FinanceDispute_shop_remittanceId_resolvedAt_idx" ON "FinanceDispute"("shop", "remittanceId", "resolvedAt");

-- CreateIndex
CREATE INDEX "FinanceAudit_shop_createdAt_idx" ON "FinanceAudit"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "FinanceAudit_shop_referenceId_idx" ON "FinanceAudit"("shop", "referenceId");

-- CreateIndex
CREATE INDEX "CourierAccount_shop_status_idx" ON "CourierAccount"("shop", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CourierAccount_shop_id_provider_key" ON "CourierAccount"("shop", "id", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "CourierAccount_shop_provider_label_key" ON "CourierAccount"("shop", "provider", "label");

-- CreateIndex
CREATE INDEX "Shipment_shop_orderId_idx" ON "Shipment"("shop", "orderId");

-- CreateIndex
CREATE INDEX "Shipment_shop_status_statusAt_idx" ON "Shipment"("shop", "status", "statusAt");

-- CreateIndex
CREATE INDEX "Shipment_shop_createdAt_id_idx" ON "Shipment"("shop", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_shop_id_key" ON "Shipment"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_shop_id_accountId_key" ON "Shipment"("shop", "id", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_shop_accountId_trackingNumber_key" ON "Shipment"("shop", "accountId", "trackingNumber");

-- CreateIndex
CREATE INDEX "ShipmentEvent_shop_accountId_occurredAt_idx" ON "ShipmentEvent"("shop", "accountId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentEvent_shop_shipmentId_eventKey_key" ON "ShipmentEvent"("shop", "shipmentId", "eventKey");

-- CreateIndex
CREATE INDEX "ReturnIntake_shop_status_updatedAt_idx" ON "ReturnIntake"("shop", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "ReturnIntake_shop_shipmentId_idx" ON "ReturnIntake"("shop", "shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnIntake_shop_accountId_reference_key" ON "ReturnIntake"("shop", "accountId", "reference");

-- CreateIndex
CREATE INDEX "Session_shop_idx" ON "Session"("shop");

-- CreateIndex
CREATE INDEX "ShopifyJob_status_runAfter_idx" ON "ShopifyJob"("status", "runAfter");

-- CreateIndex
CREATE INDEX "ShopifyJob_shop_status_idx" ON "ShopifyJob"("shop", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyJob_shop_eventId_key" ON "ShopifyJob"("shop", "eventId");

-- CreateIndex
CREATE INDEX "SupportCase_shop_status_updatedAt_idx" ON "SupportCase"("shop", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "SupportCase_shop_orderId_idx" ON "SupportCase"("shop", "orderId");

-- CreateIndex
CREATE INDEX "WhatsAppDispatch_shop_recipientKey_idx" ON "WhatsAppDispatch"("shop", "recipientKey");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppDispatch_shop_orderId_key" ON "WhatsAppDispatch"("shop", "orderId");

-- AddForeignKey
ALTER TABLE "OrderReviewEvent" ADD CONSTRAINT "OrderReviewEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MerchantOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantOrderLine" ADD CONSTRAINT "MerchantOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MerchantOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceRemittance" ADD CONSTRAINT "FinanceRemittance_shop_importId_accountId_fkey" FOREIGN KEY ("shop", "importId", "accountId") REFERENCES "FinanceRemittanceImport"("shop", "id", "accountId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceRemittanceRow" ADD CONSTRAINT "FinanceRemittanceRow_shop_remittanceId_fkey" FOREIGN KEY ("shop", "remittanceId") REFERENCES "FinanceRemittance"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceBankCredit" ADD CONSTRAINT "FinanceBankCredit_shop_importId_bankLabel_fkey" FOREIGN KEY ("shop", "importId", "bankLabel") REFERENCES "FinanceBankImport"("shop", "id", "bankLabel") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceAllocation" ADD CONSTRAINT "FinanceAllocation_shop_remittanceId_fkey" FOREIGN KEY ("shop", "remittanceId") REFERENCES "FinanceRemittance"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceAllocation" ADD CONSTRAINT "FinanceAllocation_shop_bankCreditId_fkey" FOREIGN KEY ("shop", "bankCreditId") REFERENCES "FinanceBankCredit"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceDispute" ADD CONSTRAINT "FinanceDispute_shop_remittanceId_fkey" FOREIGN KEY ("shop", "remittanceId") REFERENCES "FinanceRemittance"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_shop_orderId_fkey" FOREIGN KEY ("shop", "orderId") REFERENCES "MerchantOrder"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_shop_accountId_provider_fkey" FOREIGN KEY ("shop", "accountId", "provider") REFERENCES "CourierAccount"("shop", "id", "provider") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentEvent" ADD CONSTRAINT "ShipmentEvent_shop_shipmentId_accountId_fkey" FOREIGN KEY ("shop", "shipmentId", "accountId") REFERENCES "Shipment"("shop", "id", "accountId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierPaymentObservation" ADD CONSTRAINT "CourierPaymentObservation_shop_shipmentId_accountId_fkey" FOREIGN KEY ("shop", "shipmentId", "accountId") REFERENCES "Shipment"("shop", "id", "accountId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnIntake" ADD CONSTRAINT "ReturnIntake_shop_shipmentId_accountId_fkey" FOREIGN KEY ("shop", "shipmentId", "accountId") REFERENCES "Shipment"("shop", "id", "accountId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreMember" ADD CONSTRAINT "StoreMember_shop_fkey" FOREIGN KEY ("shop") REFERENCES "StoreWorkspace"("shop") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportCase" ADD CONSTRAINT "SupportCase_shop_orderId_fkey" FOREIGN KEY ("shop", "orderId") REFERENCES "MerchantOrder"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppDispatch" ADD CONSTRAINT "WhatsAppDispatch_shop_orderId_fkey" FOREIGN KEY ("shop", "orderId") REFERENCES "MerchantOrder"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;

