import prisma from "../db.server";

export class TrustScoreService {
    static async updateTrustScore(phoneNumber: string) {
        const customer = await prisma.trustScore.findUnique({
            where: { phoneNumber },
        });

        if (!customer) return;

        // 1. Base Calculation
        const total = customer.totalOrders;
        const delivered = customer.deliveredOrders;

        if (total === 0) return;

        let score = (delivered / total) * 100;

        // 2. Modifiers
        // Penalty for recent refusal (mock logic: if last order was refused)
        // In a real app, we'd check the OrderLog for the most recent order status
        if (customer.refusedOrders > 0 && score < 100) {
            // Simple penalty for having any refusals
            score -= 5;
        }

        // Bonus for volume
        if (total > 5) {
            score += 5;
        }

        // Clamp score
        score = Math.max(0, Math.min(100, score));

        // 3. Risk Level
        let riskLevel = "medium";
        if (score >= 80) riskLevel = "low";
        else if (score < 50) riskLevel = "high";

        // 4. Update Database
        await prisma.trustScore.update({
            where: { phoneNumber },
            data: {
                trustScore: score,
                riskLevel,
            },
        });

        return { score, riskLevel };
    }

    static async recordOrder(phoneNumber: string, status: string) {
        // Upsert customer record
        let customer = await prisma.trustScore.findUnique({
            where: { phoneNumber },
        });

        if (!customer) {
            customer = await prisma.trustScore.create({
                data: {
                    phoneNumber,
                    totalOrders: 0,
                    deliveredOrders: 0,
                    refusedOrders: 0,
                    trustScore: 0,
                    riskLevel: "unknown",
                    storesOrderedFrom: "[]",
                    cities: "[]",
                },
            });
        }

        // Update counts
        const isDelivered = status === "DELIVERED";
        const isRefused = status === "REFUSED" || status === "RETURNED";

        await prisma.trustScore.update({
            where: { phoneNumber },
            data: {
                totalOrders: { increment: 1 },
                deliveredOrders: isDelivered ? { increment: 1 } : undefined,
                refusedOrders: isRefused ? { increment: 1 } : undefined,
                lastOrderDate: new Date(),
            },
        });

        // Recalculate score
        await this.updateTrustScore(phoneNumber);
    }
}
