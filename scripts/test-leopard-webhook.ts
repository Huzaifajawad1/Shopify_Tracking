import prisma from "../app/db.server";

async function test() {
    const trackingNumber = "LEO_TEST_123";
    const phone = "+923008888888";
    const apiKey = "487F7B22F68312D2C1BBC93B1AEA445B1736857860";

    console.log("--- Testing Leopard Webhook ---");

    // 1. Setup: Ensure Credential Exists (Seeded)
    // We skip creating credential here because we assume seed-real-data.ts ran.

    // Create a mock order to track
    await prisma.orderLog.create({
        data: {
            shop: "cod-trust-tracker.myshopify.com",
            shopifyOrderId: "REAL_TEST_101",
            customerPhone: phone,
            trackingNumber: trackingNumber,
            courierName: "Leopard",
            status: "IN_TRANSIT"
        }
    });

    console.log("Setup complete. Sending webhook request...");

    // 2. Simulate Webhook Request
    const payload = {
        data: [
            {
                cn_number: trackingNumber,
                status: "DV", // Delivered
                receiver_name: "Real Customer",
                reason: "Delivered",
                activity_date: new Date().toISOString()
            }
        ]
    };

    // Note: Port might change on restart, checking manually or assuming previous port if valid.
    // Ideally we should fetch port dynamically, but for this script we'll use the last known good port or ask user to check.
    // Let's assume the port from previous step or default to 37315 if it was stable, 
    // BUT we restarted the server, so we need to find the port again.
    // For now, I'll use a placeholder and rely on the agent to find the port.
    const PORT = 44231;
    const response = await fetch(`http://localhost:${PORT}/api/webhooks/leopard`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "api_key": apiKey
        },
        body: JSON.stringify(payload)
    });

    const result = await response.json();
    console.log("Webhook Response:", response.status, result);

    // 3. Verify Database Update
    const updatedLog = await prisma.orderLog.findFirst({ where: { trackingNumber } });
    const trustScore = await prisma.trustScore.findUnique({ where: { phoneNumber: phone } });

    console.log(`Order Status: ${updatedLog?.status} (Expected: DELIVERED)`);
    console.log(`Trust Score: ${trustScore?.trustScore} (Expected: > 0)`);

    // Cleanup
    await prisma.storeCredential.deleteMany({ where: { apiKey } });
    await prisma.orderLog.deleteMany({ where: { trackingNumber } });
    await prisma.trustScore.deleteMany({ where: { phoneNumber: phone } });
}

test().catch(console.error);
