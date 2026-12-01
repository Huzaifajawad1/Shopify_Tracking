ALTER TABLE "WhatsAppDispatch"
    ADD COLUMN "senderPhoneId" TEXT,
    ADD COLUMN "deliveryStatus" TEXT,
    ADD COLUMN "deliveryAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "WhatsAppDispatch_shop_id_key" ON "WhatsAppDispatch"("shop", "id");
CREATE INDEX "WhatsAppDispatch_senderPhoneId_providerMessageId_idx"
    ON "WhatsAppDispatch"("senderPhoneId", "providerMessageId");

CREATE TABLE "WhatsAppReply" (
    "shop" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "messageKey" TEXT NOT NULL,
    "bodyCiphertext" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WhatsAppReply_pkey" PRIMARY KEY ("shop", "dispatchId", "messageKey"),
    CONSTRAINT "WhatsAppReply_shop_dispatchId_fkey" FOREIGN KEY ("shop", "dispatchId")
        REFERENCES "WhatsAppDispatch"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "WhatsAppReply_shop_dispatchId_sentAt_idx" ON "WhatsAppReply"("shop", "dispatchId", "sentAt");
