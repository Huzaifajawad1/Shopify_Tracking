-- CreateTable
CREATE TABLE "StoreCredential" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "courierName" TEXT NOT NULL,
    "apiKey" TEXT NOT NULL,
    "apiSecret" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "lastSync" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "TrustScore" (
    "phoneNumber" TEXT NOT NULL PRIMARY KEY,
    "phoneHash" TEXT,
    "totalOrders" INTEGER NOT NULL DEFAULT 0,
    "deliveredOrders" INTEGER NOT NULL DEFAULT 0,
    "refusedOrders" INTEGER NOT NULL DEFAULT 0,
    "trustScore" REAL NOT NULL DEFAULT 0.0,
    "riskLevel" TEXT NOT NULL DEFAULT 'unknown',
    "lastOrderDate" DATETIME,
    "storesOrderedFrom" TEXT NOT NULL,
    "cities" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "OrderLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopifyOrderId" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "customerPhone" TEXT NOT NULL,
    "trackingNumber" TEXT,
    "courierName" TEXT,
    "orderValue" REAL,
    "status" TEXT NOT NULL,
    "deliveryDate" DATETIME,
    "city" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
