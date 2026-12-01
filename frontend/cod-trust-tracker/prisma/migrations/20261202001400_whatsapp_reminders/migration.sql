-- AlterEnum
ALTER TYPE "LedgerReminderChannel" ADD VALUE 'WHATSAPP_CLOUD';

-- CreateEnum
CREATE TYPE "WhatsAppReminderSchedule" AS ENUM ('OFF', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "WhatsAppReminderStatus" AS ENUM ('SENDING', 'SUBMITTED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "WhatsAppReminderSetting" (
    "shop" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "templateName" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "intervalHours" INTEGER NOT NULL DEFAULT 72,
    "schedule" "WhatsAppReminderSchedule" NOT NULL DEFAULT 'OFF',
    "scheduleDay" INTEGER NOT NULL DEFAULT 0,
    "statementLink" TEXT,
    "lastWindowKey" TEXT,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppReminderSetting_pkey" PRIMARY KEY ("shop"),
    CONSTRAINT "WhatsAppReminderSetting_interval_range" CHECK ("intervalHours" >= 24 AND "intervalHours" <= 720),
    CONSTRAINT "WhatsAppReminderSetting_day_range" CHECK ("scheduleDay" >= 0 AND "scheduleDay" <= 28)
);

-- CreateTable
CREATE TABLE "WhatsAppReminderSend" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "windowKey" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "reminderId" TEXT,
    "status" "WhatsAppReminderStatus" NOT NULL DEFAULT 'SENDING',
    "providerMessageId" TEXT,
    "senderPhoneId" TEXT,
    "recipientKey" TEXT NOT NULL,
    "templateName" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "failureReason" TEXT,
    "failureCode" TEXT,
    "failureDetail" TEXT,
    "statusAt" TIMESTAMP(3),
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppReminderSend_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WhatsAppReminderSend_amount_positive" CHECK ("amountMinor" > 0)
);

-- CreateTable
CREATE TABLE "LedgerPartyPhone" (
    "shop" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "savedBy" TEXT NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerPartyPhone_pkey" PRIMARY KEY ("shop", "partyId")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppReminderSend_shop_partyId_windowKey_key" ON "WhatsAppReminderSend"("shop", "partyId", "windowKey");
CREATE UNIQUE INDEX "WhatsAppReminderSend_shop_id_key" ON "WhatsAppReminderSend"("shop", "id");
CREATE INDEX "WhatsAppReminderSend_senderPhoneId_providerMessageId_idx" ON "WhatsAppReminderSend"("senderPhoneId", "providerMessageId");
CREATE INDEX "WhatsAppReminderSend_shop_createdAt_idx" ON "WhatsAppReminderSend"("shop", "createdAt");
CREATE INDEX "WhatsAppReminderSend_shop_recipientKey_status_idx" ON "WhatsAppReminderSend"("shop", "recipientKey", "status");
