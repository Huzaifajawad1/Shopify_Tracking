export interface ShipmentStatus {
    trackingNumber: string;
    status: 'DELIVERED' | 'REFUSED' | 'RETURNED' | 'IN_TRANSIT' | 'FAILED' | 'UNKNOWN';
    deliveryDate?: Date;
    consigneePhone?: string;
    codAmount?: number;
    rawStatus: string; // The original status string from the courier
}

export interface CourierConnector {
    getShipmentStatus(trackingNumber: string): Promise<ShipmentStatus>;
    getShipmentHistory(dateFrom: Date, dateTo: Date): Promise<ShipmentStatus[]>;
}

export const COURIER_STATUS = {
    DELIVERED: 'DELIVERED',
    REFUSED: 'REFUSED',
    RETURNED: 'RETURNED',
    IN_TRANSIT: 'IN_TRANSIT',
    FAILED: 'FAILED',
    UNKNOWN: 'UNKNOWN',
} as const;
