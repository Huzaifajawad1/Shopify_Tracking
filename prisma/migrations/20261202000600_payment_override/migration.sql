-- A merchant can settle an unclassifiable gateway as COD or prepaid. Shopify re-sync never overwrites it.
ALTER TABLE "MerchantOrder" ADD COLUMN "paymentMethodOverride" TEXT;
