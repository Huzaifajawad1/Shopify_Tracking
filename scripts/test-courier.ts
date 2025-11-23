import { getCourier } from "../app/services/couriers/factory";

async function test() {
    console.log("--- Testing TCS Connector ---");
    const tcs = getCourier("TCS", "test-api-key");
    const tcsStatus = await tcs.getShipmentStatus("TCS123456");
    console.log("TCS Status:", tcsStatus);

    console.log("\n--- Testing Leopard Connector ---");
    const leopard = getCourier("Leopard", "test-api-key", "test-secret");
    const leopardStatus = await leopard.getShipmentStatus("LEO789012");
    console.log("Leopard Status:", leopardStatus);
}

test().catch(console.error);
