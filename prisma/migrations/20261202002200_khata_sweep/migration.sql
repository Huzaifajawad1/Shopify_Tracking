-- CreateTable
CREATE TABLE "KhataSweepCursor" (
    "shop" TEXT NOT NULL,
    "watermarkAt" TIMESTAMP(3),
    "watermarkId" TEXT NOT NULL DEFAULT '',
    "sweptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KhataSweepCursor_pkey" PRIMARY KEY ("shop")
);

-- CreateIndex
CREATE INDEX "KhataSweepCursor_sweptAt_idx" ON "KhataSweepCursor"("sweptAt");
