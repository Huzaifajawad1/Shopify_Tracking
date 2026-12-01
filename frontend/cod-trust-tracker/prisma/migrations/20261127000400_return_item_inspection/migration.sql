ALTER TABLE "ReturnIntake" ADD COLUMN "dispositionEvidence" TEXT,
  ADD COLUMN "noOrderItems" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "ReturnIntake_shop_id_key" ON "ReturnIntake"("shop", "id");

CREATE TABLE "ReturnItemInspection" (
    "shop" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "externalLineId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sku" TEXT,
    "restock" INTEGER NOT NULL,
    "quarantine" INTEGER NOT NULL,
    "dispose" INTEGER NOT NULL,

    CONSTRAINT "ReturnItemInspection_pkey" PRIMARY KEY ("shop", "returnId", "externalLineId"),
    CONSTRAINT "ReturnItemInspection_counts_check" CHECK (
      "restock" >= 0 AND "quarantine" >= 0 AND "dispose" >= 0
        AND ("restock" > 0 OR "quarantine" > 0 OR "dispose" > 0)
    ),
    CONSTRAINT "ReturnItemInspection_shop_returnId_fkey" FOREIGN KEY ("shop", "returnId")
      REFERENCES "ReturnIntake"("shop", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
