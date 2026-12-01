import assert from "node:assert/strict";
import test from "node:test";
import { LeopardsConnector } from "../../app/services/couriers/adapters/leopards.server";
import { CourierRequestError } from "../../app/services/couriers/http.server";

const creds = { apiKey: "KEY-SECRET", apiPassword: "PASS-SECRET" };

function connector(reply: unknown | Response) {
  const calls: { url: URL; body: Record<string, unknown> }[] = [];
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: new URL(String(input)), body: JSON.parse(String(init?.body)) });
    return reply instanceof Response ? reply : Response.json(reply);
  };
  return { calls, leopards: new LeopardsConnector(creds, request) };
}

const row = (extra: Record<string, unknown> = {}) => ({
  track_number: "KI0000000001", booked_packet_order_id: "#1001", booked_packet_status: "Pickup Request not Send", ...extra,
});

test("Leopards duplicate lookup posts shipment_order_id[] to getShipmentDetailsByOrderID and adopts the match", async () => {
  const { calls, leopards } = connector({ status: 1, error: "", data: [row()] });
  assert.deepEqual(await leopards.findBookingByReference("#1001"), { trackingNumber: "KI0000000001" });
  assert.equal(calls[0].url.pathname, "/api/getShipmentDetailsByOrderID/format/json/");
  assert.deepEqual(calls[0].body.shipment_order_id, ["#1001"]);
  assert.equal(calls[0].body.api_key, "KEY-SECRET");
});

test("Leopards duplicate lookup returns null only for a clear empty answer", async () => {
  assert.equal(await connector({ status: 1, error: "", data: [] }).leopards.findBookingByReference("#1001"), null);
});

test("Leopards duplicate lookup treats every unclear answer as an error so the attempt stays in review", async () => {
  const unclear: unknown[] = [
    { status: 0, error: "No record found" },
    { status: 1, error: "" },
    { status: 1, data: "nope" },
    { status: 1, data: [row({ booked_packet_order_id: "#2002" })] },
    { status: 1, data: [row(), row({ track_number: "KI0000000002" })] },
    { status: 1, data: [row({ booked_packet_status: "Cancelled" })] },
    { status: 1, data: [row({ track_number: "" })] },
    { oops: true },
  ];
  for (const reply of unclear) {
    await assert.rejects(connector(reply).leopards.findBookingByReference("#1001"), CourierRequestError, JSON.stringify(reply));
  }
  await assert.rejects(connector(new Response("", { status: 503 })).leopards.findBookingByReference("#1001"), CourierRequestError);
  await assert.rejects(connector({ status: 1, data: [] }).leopards.findBookingByReference("  "), CourierRequestError);
});

test("Leopards duplicate lookup never echoes credentials", async () => {
  const { leopards } = connector({ status: 0, error: "bad KEY-SECRET" });
  await assert.rejects(leopards.findBookingByReference("#1001"), (error: unknown) =>
    error instanceof CourierRequestError && !error.message.includes("KEY-SECRET"));
});
