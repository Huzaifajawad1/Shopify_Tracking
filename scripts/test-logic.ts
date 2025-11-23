import { TrustScoreService } from "../app/services/trust-score.service";
import prisma from "../app/db.server";

async function test() {
    const phone = "+923009999999";
    console.log(`--- Testing Trust Score Logic for ${phone} ---`);

    // 1. Reset
    await prisma.trustScore.deleteMany({ where: { phoneNumber: phone } });

    // 2. Simulate Orders
    console.log("Simulating 5 delivered orders...");
    for (let i = 0; i < 5; i++) {
        await TrustScoreService.recordOrder(phone, "DELIVERED");
    }

    let score = await prisma.trustScore.findUnique({ where: { phoneNumber: phone } });
    console.log(`Score after 5 deliveries: ${score?.trustScore} (Risk: ${score?.riskLevel})`);

    // 3. Simulate Refusal
    console.log("Simulating 1 refused order...");
    await TrustScoreService.recordOrder(phone, "REFUSED");

    score = await prisma.trustScore.findUnique({ where: { phoneNumber: phone } });
    console.log(`Score after refusal: ${score?.trustScore} (Risk: ${score?.riskLevel})`);
}

test().catch(console.error);
