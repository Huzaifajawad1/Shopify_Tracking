import prisma from "../db.server";
import { getCourier } from "./couriers/factory";
import { TrustScoreService } from "./trust-score.service";

export class SyncService {
    static async syncStore(shop: string) {
        console.log(`[Sync] Starting sync for shop: ${shop}`);

        // 1. Get Credentials
        const credentials = await prisma.storeCredential.findMany({
            where: { shop, status: "active" },
        });

        if (credentials.length === 0) {
            console.log(`[Sync] No active credentials found for ${shop}`);
            return { success: false, message: "No credentials found" };
        }

        let processedCount = 0;

        // 2. Iterate over each courier account
        for (const cred of credentials) {
            try {
                const courier = getCourier(cred.courierName, cred.apiKey, cred.apiSecret);

                // In a real app, we would fetch history. 
                // For this demo, we'll simulate finding a few shipments.
                // const shipments = await courier.getShipmentHistory(last30Days, today);

                // MOCK DATA SIMULATION
                const mockShipments = [
                    { trackingNumber: "TCS1001", status: "DELIVERED", phone: "+923001111111" },
                    { trackingNumber: "TCS1002", status: "REFUSED", phone: "+923002222222" },
                    { trackingNumber: "TCS1003", status: "DELIVERED", phone: "+923001111111" }, // Repeat customer
                ];

                for (const shipment of mockShipments) {
                    // 3. Update Trust Score
                    await TrustScoreService.recordOrder(shipment.phone, shipment.status);

                    // 4. Log Order
                    await prisma.orderLog.create({
                        data: {
                            shop,
                            shopifyOrderId: "mock_id_" + Math.random(), // We'd link this to real Shopify Order ID
                            customerPhone: shipment.phone,
                            trackingNumber: shipment.trackingNumber,
                            courierName: cred.courierName,
                            status: shipment.status,
                            deliveryDate: new Date(),
                        }
                    });

                    processedCount++;
                }

                // Update last sync time
                await prisma.storeCredential.update({
                    where: { id: cred.id },
                    data: { lastSync: new Date() }
                });

            } catch (error) {
                console.error(`[Sync] Error syncing ${cred.courierName}:`, error);
            }
        }

        return { success: true, processed: processedCount };
    }
}
