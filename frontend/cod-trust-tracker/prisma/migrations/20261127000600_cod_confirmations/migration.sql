ALTER TABLE "MerchantOrder" ADD COLUMN "confirmationRevision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "CodConfirmation" (
    "id" SERIAL NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CodConfirmation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CodConfirmation_shop_orderId_id_idx" ON "CodConfirmation"("shop", "orderId", "id");

ALTER TABLE "CodConfirmation" ADD CONSTRAINT "CodConfirmation_shop_orderId_fkey"
  FOREIGN KEY ("shop", "orderId") REFERENCES "MerchantOrder"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;
