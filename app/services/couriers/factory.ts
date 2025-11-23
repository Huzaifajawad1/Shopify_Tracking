import type { CourierConnector } from "./courier.interface";
import { TCSConnector } from "./tcs.connector";
import { LeopardConnector } from "./leopard.connector";

export function getCourier(
    courierName: string,
    apiKey: string,
    apiSecret?: string | null
): CourierConnector {
    switch (courierName.toUpperCase()) {
        case "TCS":
            return new TCSConnector(apiKey, apiSecret);
        case "LEOPARD":
            return new LeopardConnector(apiKey, apiSecret);
        default:
            throw new Error(`Courier ${courierName} not supported`);
    }
}
