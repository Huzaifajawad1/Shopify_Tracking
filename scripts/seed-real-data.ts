import prisma from "../app/db.server";

async function seed() {
    const API_KEY = "487F7B22F68312D2C1BBC93B1AEA445B1736857860";
    const SHOP = "cod-trust-tracker.myshopify.com"; // Default dev shop

    console.log("--- Seeding Real Leopard API Key ---");

    // 1. Clear existing Leopard credentials for this shop
    await prisma.storeCredential.deleteMany({
        where: {
            shop: SHOP,
            courierName: "Leopard"
        }
    });

    // 2. Create new credential
    await prisma.storeCredential.create({
        data: {
            shop: SHOP,
            courierName: "Leopard",
            apiKey: API_KEY,
            status: "active"
        }
    });

    console.log("✅ API Key saved successfully!");
    console.log(`Key: ${API_KEY.substring(0, 10)}...`);
    console.log("You can now use the webhook with this key.");
}

seed().catch(console.error);
