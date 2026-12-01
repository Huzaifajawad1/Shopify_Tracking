-- CreateTable
CREATE TABLE "CourierSyncSettings" (
    "shop" TEXT NOT NULL,
    "trackingIntervalMinutes" INTEGER NOT NULL DEFAULT 60,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierSyncSettings_pkey" PRIMARY KEY ("shop")
);

-- CreateTable
CREATE TABLE "LabelLogo" (
    "shop" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "bytes" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabelLogo_pkey" PRIMARY KEY ("shop")
);
