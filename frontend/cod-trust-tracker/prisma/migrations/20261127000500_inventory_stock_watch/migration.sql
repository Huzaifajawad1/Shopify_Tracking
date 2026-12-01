CREATE TABLE "InventoryStockWatch" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "itemLabel" TEXT NOT NULL,
    "locationName" TEXT NOT NULL,
    "threshold" INTEGER NOT NULL,

    CONSTRAINT "InventoryStockWatch_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InventoryStockWatch_nonnegative_threshold" CHECK ("threshold" >= 0),
    CONSTRAINT "InventoryStockWatch_shop_fkey" FOREIGN KEY ("shop") REFERENCES "StoreWorkspace"("shop") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "InventoryStockWatch_shop_itemId_locationId_key" ON "InventoryStockWatch"("shop", "itemId", "locationId");
CREATE INDEX "InventoryStockWatch_shop_id_idx" ON "InventoryStockWatch"("shop", "id");
