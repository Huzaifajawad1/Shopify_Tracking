-- CreateTable
CREATE TABLE "StaffLocalePreference" (
    "shop" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffLocalePreference_pkey" PRIMARY KEY ("shop","userId")
);
