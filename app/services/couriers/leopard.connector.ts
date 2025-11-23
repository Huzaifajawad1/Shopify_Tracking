import { CourierConnector, ShipmentStatus, COURIER_STATUS } from "./courier.interface";

export class LeopardConnector implements CourierConnector {
    private apiKey: string;
    private apiSecret?: string | null;
    private baseUrl = "http://new.leopardscod.com/webservice"; // Placeholder URL

    constructor(apiKey: string, apiSecret?: string | null) {
        this.apiKey = apiKey;
        this.apiSecret = apiSecret;
    }

    async getShipmentStatus(trackingNumber: string): Promise<ShipmentStatus> {
        console.log(`[Leopard] Fetching status for ${trackingNumber} using Key: ${this.apiKey}`);

        // Mock response
        return {
            trackingNumber,
            status: COURIER_STATUS.IN_TRANSIT,
            rawStatus: "In Process",
            codAmount: 3000
        };
    }

    async getShipmentHistory(dateFrom: Date, dateTo: Date): Promise<ShipmentStatus[]> {
        console.log(`[Leopard] Fetching history from ${dateFrom} to ${dateTo}`);
        return [];
    }
}
