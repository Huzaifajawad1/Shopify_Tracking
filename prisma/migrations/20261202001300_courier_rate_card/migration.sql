-- CreateTable
CREATE TABLE "CourierRateCard" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'PKR',
    "codFeeBps" INTEGER NOT NULL DEFAULT 0,
    "codFeeMinMinor" BIGINT NOT NULL DEFAULT 0,
    "fuelSurchargeBps" INTEGER NOT NULL DEFAULT 0,
    "toleranceMinor" BIGINT NOT NULL DEFAULT 1000,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierRateCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierRateSlab" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    "upToGrams" INTEGER NOT NULL,
    "freightMinor" BIGINT NOT NULL,

    CONSTRAINT "CourierRateSlab_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CourierRateCard_shop_id_key" ON "CourierRateCard"("shop", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CourierRateCard_shop_accountId_key" ON "CourierRateCard"("shop", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "CourierRateSlab_shop_cardId_zone_upToGrams_key" ON "CourierRateSlab"("shop", "cardId", "zone", "upToGrams");

-- AddForeignKey
ALTER TABLE "CourierRateSlab" ADD CONSTRAINT "CourierRateSlab_shop_cardId_fkey" FOREIGN KEY ("shop", "cardId") REFERENCES "CourierRateCard"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE;
