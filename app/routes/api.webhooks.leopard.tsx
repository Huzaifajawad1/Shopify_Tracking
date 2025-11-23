import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { TrustScoreService } from "../services/trust-score.service";

// Leopard Status Codes Mapping
const LEOPARD_STATUS_MAP: Record<string, string> = {
    "RC": "IN_TRANSIT", // Booked
    "AC": "IN_TRANSIT", // Assigned to Courier
    "DV": "DELIVERED",  // Delivered
    "PN1": "IN_TRANSIT", // 1st Attempt
    "PN2": "IN_TRANSIT", // 2nd Attempt
    "RO": "REFUSED",    // Being Returned (usually refused)
    "RN1": "REFUSED",   // Return Attempt 1
    "RN2": "REFUSED",   // Return Attempt 2
    "RW": "RETURNED",   // Returned to Warehouse
    "DW": "RETURNED",   // Delivered to Warehouse
    "RS": "RETURNED",   // Returned to Shipper
    "DR": "RETURNED",   // Delivered to Vendor
    "AR": "IN_TRANSIT", // Arrived at Station
    "DP": "IN_TRANSIT", // Dispatched
    "NR": "REFUSED",    // Ready for Return
    "SP": "IN_TRANSIT", // Shipment Picked
};

export const action = async ({ request }: ActionFunctionArgs) => {
    const start = Date.now();
    console.log(`[Leopard Webhook] Received ${request.method} request`);

    if (request.method !== "POST") {
        return Response.json({ status: 0, errors: ["Method not allowed"] }, { status: 405 });
    }

    // 1. Security Check (Token)
    const apiKey = request.headers.get("api_key");

    if (!apiKey) {
        console.warn("[Leopard Webhook] Missing api_key header");
        return Response.json({ status: 0, errors: ["Unauthorized: Missing api_key"] }, { status: 401 });
    }

    // Verify API Key exists in our DB
    const credential = await prisma.storeCredential.findFirst({
        where: { apiKey: apiKey, courierName: "Leopard" }
    });

    if (!credential) {
        console.warn(`[Leopard Webhook] Invalid api_key: ${apiKey.substring(0, 5)}...`);
        return Response.json({ status: 0, errors: ["Unauthorized: Invalid api_key"] }, { status: 401 });
    }

    try {
        const payload = await request.json();
        console.log(`[Leopard Webhook] Payload:`, JSON.stringify(payload));

        const updates = payload.data;

        if (!Array.isArray(updates)) {
            console.error("[Leopard Webhook] Invalid data format: 'data' is not an array");
            return Response.json({ status: 0, errors: ["Invalid data format"] }, { status: 400 });
        }

        let successCount = 0;

        for (const update of updates) {
            const { cn_number, status, receiver_name, activity_date } = update;

            // Map Status
            const mappedStatus = LEOPARD_STATUS_MAP[status] || "UNKNOWN";

            // Find the order to get the phone number
            const orderLog = await prisma.orderLog.findFirst({
                where: { trackingNumber: cn_number }
            });

            if (orderLog) {
                // Update Trust Score
                await TrustScoreService.recordOrder(orderLog.customerPhone, mappedStatus);

                // Update OrderLog status
                await prisma.orderLog.update({
                    where: { id: orderLog.id },
                    data: { status: mappedStatus, deliveryDate: new Date(activity_date) }
                });

                console.log(`[Leopard Webhook] Updated ${cn_number} to ${mappedStatus}`);
                successCount++;
            } else {
                console.warn(`[Leopard Webhook] Tracking number ${cn_number} not found in logs.`);
            }
        }

        const duration = Date.now() - start;
        console.log(`[Leopard Webhook] Processed ${updates.length} updates in ${duration}ms. Success: ${successCount}`);

        return Response.json([{ status: 1, errors: [] }], { status: 202 });

    } catch (error) {
        console.error("[Leopard Webhook] Critical Error:", error);
        return Response.json({ status: 0, errors: ["Internal Server Error"] }, { status: 500 });
    }
};
