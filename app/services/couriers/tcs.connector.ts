import { CourierConnector, ShipmentStatus, COURIER_STATUS } from "./courier.interface";

export class TCSConnector implements CourierConnector {
    private apiKey: string;
    private apiSecret?: string | null;
    private baseUrl = "https://api.tcscourier.com/v1"; // Placeholder URL

    constructor(apiKey: string, apiSecret?: string | null) {
        this.apiKey = apiKey;
        this.apiSecret = apiSecret;
    }

    async getShipmentStatus(trackingNumber: string): Promise<ShipmentStatus> {
        // Placeholder logic until real API is connected
        console.log(`[TCS] Fetching status for ${trackingNumber} using Key: ${this.apiKey}`);

        // Simulate API call
        // const response = await fetch(`${this.baseUrl}/track?cn=${trackingNumber}`, {
        //   headers: { 'X-IBM-Client-Id': this.apiKey }
        // });

        // Mock response
        return {
            trackingNumber,
            status: COURIER_STATUS.DELIVERED,
            deliveryDate: new Date(),
            rawStatus: "DELIVERED",
            codAmount: 5000
        };
    }

    async getShipmentHistory(dateFrom: Date, dateTo: Date): Promise<ShipmentStatus[]> {
        console.log(`[TCS] Fetching history from ${dateFrom} to ${dateTo}`);
        return [];
    }
}
