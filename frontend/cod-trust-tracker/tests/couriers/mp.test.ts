import assert from "node:assert/strict";
import test from "node:test";
import { MpConnector, mapMpStatus, parseMpTime } from "../../app/services/couriers/adapters/mp.server";
import { CourierRequestError } from "../../app/services/couriers/http.server";
import type { CourierBookingRequest } from "../../app/services/couriers/types";

const credentials = {
  username: "demo-user", password: "s3cret-pass", accountNo: "4T000", locationId: "41",
  insertType: "19", returnLocation: "41", subAccountId: "2",
};

type Call = { url: URL; body: Record<string, unknown> | null };

function connector(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fake = (async (input: URL | string, init?: RequestInit) => {
    const call = { url: new URL(String(input)), body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { calls, mp: new MpConnector(credentials, fake) };
}

const booking = (overrides: Partial<CourierBookingRequest> = {}): CourierBookingRequest => ({
  orderReference: "#1001", idempotencyKey: "k1",
  consignee: { name: "Ali Khan", phone: "+92 300 1234567", address1: "House 1", address2: "DHA", city: "Karachi" },
  destinationCity: { name: "Karachi" }, codMinor: 250_000n, currency: "PKR", pieces: 1, weightGrams: 500,
  productDescription: "Shirt", specialInstructions: "Call first",
  shipper: { businessName: "Shop", contactName: "Owner", contactPhone: "03000000000", pickupAddress: "Lahore", originCity: "Lahore" },
  serviceType: "Overnight", ...overrides,
});

const tracking = (cn: string, events: object[]) => [{
  isSuccess: "true", message: "Consignment Number Valid",
  tracking_Details: [{ ConsignmentNumber: cn, CNTrackingDetail: events }],
}];

test("M&P parses month-first tracking times as Pakistan time", () => {
  // 03/04/2026 is 4 March, not 3 April.
  assert.equal(parseMpTime("03/04/2026 10:00:00")?.toISOString(), "2026-03-04T05:00:00.000Z");
  assert.equal(parseMpTime("02/20/2025 11:49:14")?.toISOString(), "2025-02-20T06:49:14.000Z");
  assert.equal(parseMpTime("20/02/2025 11:49:14"), undefined);
  assert.equal(parseMpTime("garbage"), undefined);
});

test("M&P maps statuses conservatively and leaves unknown ones unmapped", () => {
  assert.equal(mapMpStatus("Booked"), "BOOKED");
  assert.equal(mapMpStatus("D-DELIVERED"), "DELIVERED");
  assert.equal(mapMpStatus("Out for Delivery"), "OUT_FOR_DELIVERY");
  assert.equal(mapMpStatus("UNDELIVERED"), "DELIVERY_FAILED");
  assert.equal(mapMpStatus("RS-Return to Shipper"), "RETURNED");
  assert.equal(mapMpStatus("Return in process"), "RETURN_IN_TRANSIT");
  assert.equal(mapMpStatus("Something new"), undefined);
});

test("M&P single tracking uses the credential-free endpoint and orders events by time", async () => {
  const { mp, calls } = connector(() => Response.json(tracking("544794010101495", [
    { TrackingTagID: "2", TransactionTime: "03/04/2026 12:00:00", Location: "KHI", TrackingStatus: "Delivered" },
    { TrackingTagID: "1", TransactionTime: "03/03/2026 09:00:00", Location: "LHE", TrackingStatus: "Booked" },
  ])));
  const result = await mp.track("544794010101495");
  assert.equal(calls[0].url.hostname, "tracking.mulphilog.com.pk");
  assert.equal(calls[0].url.searchParams.get("id"), "4");
  assert.equal(calls[0].body, null);
  assert.equal(result.status, "DELIVERED");
  assert.equal(result.rawStatus, "Delivered");
  assert.deepEqual(result.events?.map((event) => event.status), ["BOOKED", "DELIVERED"]);
  assert.equal(result.events?.[1].occurredAt.toISOString(), "2026-03-04T07:00:00.000Z");
  const again = await mp.track("544794010101495");
  assert.deepEqual(again.events?.map((event) => event.reference), result.events?.map((event) => event.reference));
});

test("M&P rejects a mismatched consignment number and missing records", async () => {
  const other = connector(() => Response.json(tracking("999", [])));
  await assert.rejects(other.mp.track("111"), /different consignment number/);
  const none = connector(() => Response.json([{ isSuccess: "false", message: "Invalid Consignment Number" }]));
  await assert.rejects(none.mp.track("111"), /could not find/);
});

test("M&P bulk tracking batches 200 consignments and ignores unrequested rows", async () => {
  const numbers = Array.from({ length: 201 }, (_, i) => `CN${i}`);
  const { mp, calls } = connector((call) => {
    const list = call.body?.Consignments as string[];
    return Response.json(tracking(list[0], [{ TrackingTagID: "1", TransactionTime: "03/04/2026 10:00:00", TrackingStatus: "Booked" }]));
  });
  const map = await mp.trackMany(numbers);
  assert.equal(calls.length, 2);
  assert.equal((calls[0].body?.Consignments as string[]).length, 200);
  assert.equal(calls[0].body?.AccountNo, "4T000");
  assert.deepEqual([...map.keys()], ["CN0", "CN200"]);
});

test("M&P booking sends whole rupees and returns the consignment number", async () => {
  const { mp, calls } = connector(() => Response.json([{ isSuccess: "true", message: "Order saved successfully!", orderReferenceId: "544794010101495" }]));
  const result = await mp.book(booking());
  assert.deepEqual(result, { trackingNumber: "544794010101495", courierReference: "#1001", labelAvailable: false });
  const body = calls[0].body!;
  assert.equal(calls[0].url.pathname, "/mycodapi/api/Booking/InsertBookingData");
  assert.equal(body.codAmount, 2500);
  assert.equal(body.consigneeMobNo, "03001234567");
  assert.equal(body.weight, 0.5);
  assert.equal(body.InsertType, 19);
  assert.equal(body.subAccountId, 2);
  assert.equal(body.consigneeAddress, "House 1, DHA");
});

test("M&P refuses COD above 99999 and paisa amounts before calling M&P", async () => {
  const { mp, calls } = connector(() => Response.json([]));
  await assert.rejects(mp.book(booking({ codMinor: 10_000_000n })), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /99,999/.test(error.message));
  await mp.book(booking({ codMinor: 9_999_900n })).catch(() => undefined);
  assert.equal(calls.length, 1, "99999 itself is allowed");
  calls.length = 0;
  await assert.rejects(mp.book(booking({ codMinor: 125_099n })), /whole-rupee/);
  assert.equal(calls.length, 0);
});

test("M&P booking rejection is definite and a missing consignment number is ambiguous", async () => {
  const rejected = connector(() => Response.json([{ isSuccess: "false", message: "Invalid destination city" }]));
  await assert.rejects(rejected.mp.book(booking()), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /Invalid destination city/.test(error.message));
  const noCn = connector(() => Response.json([{ isSuccess: "true", message: "saved" }]));
  await assert.rejects(noCn.mp.book(booking()), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
  const serverError = connector(() => new Response("oops", { status: 502 }));
  await assert.rejects(serverError.mp.book(booking()), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
  const garbage = connector(() => new Response("<html>"));
  await assert.rejects(garbage.mp.book(booking()), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
});

test("M&P never echoes credentials in errors", async () => {
  const echo = connector(() => Response.json([{ isSuccess: "false", message: "user demo-user pass s3cret-pass bad" }]));
  await assert.rejects(echo.mp.book(booking()), (error: unknown) =>
    error instanceof Error && !error.message.includes("s3cret-pass") && !error.message.includes("demo-user"));
  const denied = connector(() => new Response("no", { status: 401 }));
  await assert.rejects(denied.mp.checkConnection(), /did not authorize/);
  const auth = connector(() => Response.json([{ isSuccess: "false", message: "Invalid username or password" }]));
  await assert.rejects(auth.mp.checkConnection(), /did not authorize/);
});

test("M&P void checks the per-consignment result", async () => {
  const ok = connector(() => Response.json({ orderReferenceIdList: [{ consignmentNumber: "123", success: true, message: "CN marked void" }] }));
  await ok.mp.cancel("123");
  assert.deepEqual(ok.calls[0].body?.consignmentNumberList, ["123"]);
  const no = connector(() => Response.json({ orderReferenceIdList: [{ consignmentNumber: "123", success: false, message: "Already dispatched" }] }));
  await assert.rejects(no.mp.cancel("123"), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /Already dispatched/.test(error.message));
  const odd = connector(() => Response.json({ orderReferenceIdList: [{ consignmentNumber: "999", success: true }] }));
  await assert.rejects(odd.mp.cancel("123"), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
});

test("M&P connection check and city list use documented fields; no label or payment capability", async () => {
  const ok = connector(() => Response.json([{ isSuccess: true, message: "Success", Details: [] }]));
  await ok.mp.checkConnection();
  assert.equal(ok.calls[0].body?.locationID, "41");
  assert.match(String(ok.calls[0].body?.dateFrom), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const cities = connector(() => Response.json([{ City: ["ALI ABAD ", "Karachi"] }]));
  assert.deepEqual(await cities.mp.cities(), [{ name: "ALI ABAD" }, { name: "Karachi" }]);
  assert.equal("label" in ok.mp, false);
  assert.equal("paymentStatus" in ok.mp, false);
});
