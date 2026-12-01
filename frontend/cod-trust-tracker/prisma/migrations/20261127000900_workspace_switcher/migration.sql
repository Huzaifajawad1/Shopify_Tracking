CREATE TABLE "WorkspaceSwitchCode" (
    "codeHash" TEXT NOT NULL,
    "sourceShop" TEXT NOT NULL,
    "sourceActor" TEXT NOT NULL,
    "destinationShop" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceSwitchCode_pkey" PRIMARY KEY ("codeHash"),
    CONSTRAINT "WorkspaceSwitchCode_sourceShop_fkey" FOREIGN KEY ("sourceShop") REFERENCES "StoreWorkspace"("shop") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "WorkspaceSwitchCode_sourceShop_sourceActor_key" ON "WorkspaceSwitchCode"("sourceShop", "sourceActor");
CREATE INDEX "WorkspaceSwitchCode_destinationShop_idx" ON "WorkspaceSwitchCode"("destinationShop");

CREATE TABLE "WorkspaceSwitchLink" (
    "id" TEXT NOT NULL,
    "leftShop" TEXT NOT NULL,
    "leftActor" TEXT NOT NULL,
    "rightShop" TEXT NOT NULL,
    "rightActor" TEXT NOT NULL,

    CONSTRAINT "WorkspaceSwitchLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WorkspaceSwitchLink_leftShop_fkey" FOREIGN KEY ("leftShop") REFERENCES "StoreWorkspace"("shop") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkspaceSwitchLink_rightShop_fkey" FOREIGN KEY ("rightShop") REFERENCES "StoreWorkspace"("shop") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "WorkspaceSwitchLink_leftShop_leftActor_rightShop_rightActor_key" ON "WorkspaceSwitchLink"("leftShop", "leftActor", "rightShop", "rightActor");
CREATE INDEX "WorkspaceSwitchLink_rightShop_rightActor_idx" ON "WorkspaceSwitchLink"("rightShop", "rightActor");
