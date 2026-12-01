import assert from "node:assert/strict";
import test from "node:test";
import { LeopardsConnector } from "../../app/services/couriers/adapters/leopards.server";
import { CourierRequestError } from "../../app/services/couriers/http.server";
import type { CourierBookingRequest } from "../../app/services/couriers/types";

const creds = { apiKey: "KEY-SECRET", apiPassword: "PASS-SECRET" };
const cityList = {
  status: 1, error: "0",
  city_list: [
    { id: 789, name: "Lahore", allow_as_origin: true, allow_as_destination: true },
    { id: 790, name: "Karachi", allow_as_origin: true, allow_as_destination: true },
    { id: 801, name: "Dupe", allow_as_origin: true, allow_as_destination: true },
    { id: 802, name: " dupe ", allow_as_origin: true, allow_as_destination: true },
  ],
};

type Call = { url: URL; body: Record<string, unknown> | null; method: string };
function fake(handler: (call: Call) => unknown) {
  const calls: Call[] = [];
  const request: typeof fetch = async (input, init) => {
    const call = { url: new URL(String(input)), body: init?.body ? JSON.parse(String(init.body)) : null, method: init?.method ?? "GET" };
    calls.push(call);
    const reply = handler(call);
    return reply instanceof Response ? reply : Response.json(reply);
  };
  return { calls, request };
}

const booking: CourierBookingRequest = {
  orderReference: "#1001", idempotencyKey: "k1",
  consignee: { name: "Ali Khan", phone: "0300-1234567", address1: "House 1", address2: "DHA", city: "lahore" },
  destinationCity: { name: "  LAHORE " }, codMinor: 250000n, currency: "PKR", pieces: 1, weightGrams: 750,
  productDescription: "Shirt", specialInstructions: "", 
  shipper: { businessName: "S", contactName: "C", contactPhone: "0300", pickupAddress: "A", originCity: "Karachi" },
  serviceType: "",
};

test("Leopards sends credentials in the POST body and checks the connection with getAllCities", async () => {
  const { calls, request } = fake(() => cityList);
  const connector = new LeopardsConnector(creds, request);
  assert.equal(connector.provider, "LEOPARDS");
  await connector.checkConnection();
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url.pathname, "/api/getAllCities/format/json/");
  assert.equal(calls[0].url.search, "");
  assert.equal(calls[0].body?.api_key, "KEY-SECRET");
  assert.equal(calls[0].body?.api_password, "PASS-SECRET");
  assert.deepEqual((await connector.cities()).slice(0, 2), [{ code: "789", name: "Lahore" }, { code: "790", name: "Karachi" }]);
  assert.equal(calls.length, 1, "city list is cached");
});

test("HTTP 200 with status 0 is a failure and never echoes credentials", async () => {
  const bad = fake(() => ({ status: 0, error: "Invalid API Key" }));
  await assert.rejects(new LeopardsConnector(creds, bad.request).checkConnection(), { message: "Leopards did not authorize this merchant account." });
  const other = fake(() => ({ status: 0, error: "Something KEY-SECRET odd 03001234567" }));
  await assert.rejects(new LeopardsConnector(creds, other.request).checkConnection(), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && !error.message.includes("03001234567"));
  const http403 = fake(() => new Response("", { status: 403 }));
  await assert.rejects(new LeopardsConnector(creds, http403.request).checkConnection(), /did not authorize/);
});

test("Leopards books with resolved city ids, whole-rupee COD and grams", async () => {
  const { calls, request } = fake(({ url }) =>
    url.pathname.includes("getAllCities") ? cityList : { status: 1, error: 0, track_number: "KI0000000001", slip_link: "https://x" });
  const connector = new LeopardsConnector(creds, request, { originCity: "karachi" });
  assert.deepEqual(await connector.book(booking), { trackingNumber: "KI0000000001", labelAvailable: false });
  const sent = calls.find((c) => c.url.pathname.includes("bookPacket"))!.body!;
  assert.equal(sent.destination_city, "789");
  assert.equal(sent.origin_city, "790");
  assert.equal(sent.booked_packet_collect_amount, 2500);
  assert.equal(sent.booked_packet_weight, 750);
  assert.equal(sent.booked_packet_order_id, "#1001");
  assert.equal(sent.consignment_phone, "03001234567");
  assert.equal(sent.consignment_address, "House 1, DHA");
  assert.equal(sent.special_instructions, "None");
  assert.equal(sent.shipment_type, "overnight");
  assert.equal(new LeopardsConnector(creds, request).provider, "LEOPARDS");
});

test("Leopards booking refuses ambiguous, unknown and paisa input before any booking call", async () => {
  const { calls, request } = fake(() => cityList);
  const connector = new LeopardsConnector(creds, request, { originCity: "self" });
  const definite = (pattern: RegExp) => (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && pattern.test(error.message);
  await assert.rejects(connector.book({ ...booking, destinationCity: { name: "Dupe" } }), definite(/no single destination city/));
  await assert.rejects(connector.book({ ...booking, destinationCity: { name: "Atlantis" } }), definite(/no single destination city/));
  await assert.rejects(connector.book({ ...booking, codMinor: 125099n }), definite(/whole-rupee/));
  assert.ok(!calls.some((c) => c.url.pathname.includes("bookPacket")));
});

test("Leopards booking: status 0 is a definite rejection, transport failures are ambiguous", async () => {
  const rejected = fake(({ url }) => url.pathname.includes("getAllCities") ? cityList : { status: 0, error: "Invalid weight", track_number: null });
  await assert.rejects(new LeopardsConnector(creds, rejected.request, { originCity: "self" }).book(booking), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /Invalid weight/.test(error.message));
  const noCn = fake(({ url }) => url.pathname.includes("getAllCities") ? cityList : { status: 1, error: 0 });
  await assert.rejects(new LeopardsConnector(creds, noCn.request, { originCity: "self" }).book(booking), (error: unknown) =>
    error instanceof CourierRequestError && error.ambiguous);
  const gateway = fake(({ url }) => url.pathname.includes("getAllCities") ? cityList : new Response("", { status: 504 }));
  await assert.rejects(new LeopardsConnector(creds, gateway.request, { originCity: "self" }).book(booking), (error: unknown) =>
    error instanceof CourierRequestError && error.ambiguous);
  const garbled = fake(({ url }) => url.pathname.includes("getAllCities") ? cityList : { hello: 1 });
  await assert.rejects(new LeopardsConnector(creds, garbled.request, { originCity: "self" }).book(booking), (error: unknown) =>
    error instanceof CourierRequestError && error.ambiguous);
});

const packet = (cn: string, status: string) => ({
  track_number: cn, booked_packet_status: status, consignment_name_eng: "PII", consignment_phone: "0300",
  "Tracking Detail": [
    { Staus: "Pickup Request Sent", "Activity Date": "2026-12-01 10:00:00", "Reciever Name": "PII" },
    { Status: status, "Activity Date": "02/12/2026 09:30:00", Reason: "x" },
    { Staus: "Odd", "Activity Date": "garbage" },
  ],
});

test("Leopards tracking maps statuses, tolerates misspelled keys and matches by tracking number", async () => {
  const { calls, request } = fake(() => ({ status: 1, error: 0, packet_list: [packet("KI1", "Delivered"), packet("KI2", "Pending"), packet("KI9", "Dispatched")] }));
  const connector = new LeopardsConnector(creds, request);
  const many = await connector.trackMany(["KI1", "KI2", "KI3"]);
  assert.deepEqual([...many.keys()], ["KI1", "KI2"]);
  assert.equal(calls[0].body?.track_numbers, "KI1,KI2,KI3");
  const one = many.get("KI1")!;
  assert.equal(one.status, "DELIVERED");
  assert.equal(one.events?.length, 2);
  assert.equal(one.events?.[0].status, "BOOKED");
  assert.equal(one.events?.[1].occurredAt.toISOString(), "2026-12-02T04:30:00.000Z");
  assert.equal(many.get("KI2")?.status, "DELIVERY_FAILED");
  assert.ok(!JSON.stringify(one).includes("PII"));
  await assert.rejects(connector.track("KI3"), /no tracking/);
  const unknown = new LeopardsConnector(creds, fake(() => ({ status: 1, packet_list: [{ track_number: "KI1", booked_packet_status: "Mystery" }] })).request);
  assert.deepEqual(await unknown.track("KI1"), { status: undefined, rawStatus: "Mystery" });
});

test("Leopards tracking batches at 25 CNs", async () => {
  const { calls, request } = fake(() => ({ status: 1, packet_list: [] }));
  const numbers = Array.from({ length: 60 }, (_, i) => `KI${i}`);
  await new LeopardsConnector(creds, request).trackMany(numbers);
  assert.deepEqual(calls.map((c) => String(c.body?.track_numbers).split(",").length), [25, 25, 10]);
});

test("Leopards cancels and reports per-CN failure as a definite rejection", async () => {
  const ok = fake(() => ({ status: 1, error: 0 }));
  await new LeopardsConnector(creds, ok.request).cancel("KI1");
  assert.equal(ok.calls[0].url.pathname, "/api/cancelBookedPackets/format/json/");
  assert.equal(ok.calls[0].body?.cn_numbers, "KI1");
  const failed = fake(() => ({ status: 0, error: { KI1: "Already dispatched" } }));
  await assert.rejects(new LeopardsConnector(creds, failed.request).cancel("KI1"), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /rejected the cancellation/.test(error.message));
  const down = fake(() => new Response("", { status: 500 }));
  await assert.rejects(new LeopardsConnector(creds, down.request).cancel("KI1"), (error: unknown) =>
    error instanceof CourierRequestError && error.ambiguous);
});

test("Leopards payment status is courier-reported only and matches the tracking number", async () => {
  const { calls, request } = fake(() => ({
    status: 1, error: "0",
    payment_list: [{ booked_packet_cn: 1234567890, status: "Paid", invoice_cheque_no: "CH-1", invoice_cheque_date: "2026-12-05" }],
  }));
  const connector = new LeopardsConnector(creds, request);
  assert.deepEqual(await connector.paymentStatus("1234567890"), {
    settledByProvider: true, settlementDate: "2026-12-05", upfrontReference: "CH-1", reserveReference: null,
  });
  assert.equal(calls[0].method, "GET");
  await assert.rejects(connector.paymentStatus("999"), /different tracking number/);
  const pending = new LeopardsConnector(creds, fake(() => ({ status: 1, payment_list: [{ booked_packet_cn: "5", status: "Unpaid" }] })).request);
  assert.equal((await pending.paymentStatus("5")).settledByProvider, false);
  const failed = new LeopardsConnector(creds, fake(() => ({ status: 0, error: "Invalid API Key" })).request);
  await assert.rejects(failed.paymentStatus("5"), (error: unknown) => error instanceof Error && !error.message.includes("KEY-SECRET"));
});

test("Leopards does not claim a label capability", () => {
  const connector = new LeopardsConnector(creds, fake(() => ({})).request);
  assert.equal("label" in connector, false);
  assert.equal("loadsheet" in connector, false);
});
