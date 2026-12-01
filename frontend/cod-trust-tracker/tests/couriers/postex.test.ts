import assert from "node:assert/strict";
import test from "node:test";
import { PostExConnector } from "../../app/services/couriers/adapters/postex.server";
import { CourierRequestError } from "../../app/services/couriers/postex.server";
import { CourierRequestError as FrameworkError } from "../../app/services/couriers/http.server";
import type { CourierBookingRequest } from "../../app/services/couriers/types";

test("the legacy module re-exports the adapter errors", () => {
  assert.equal(CourierRequestError, FrameworkError);
});

test("PostEx lists operational cities and fetches one label at a time", async () => {
  const connector = new PostExConnector("t", async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("get-operational-city")) {
      return Response.json({ statusCode: "200", dist: [{ operationalCityName: "Karachi" }, { operationalCityName: "Lahore" }] });
    }
    return new Response("%PDF-1.4");
  });
  assert.equal(connector.provider, "POSTEX");
  assert.deepEqual(await connector.cities(), [{ name: "Karachi" }, { name: "Lahore" }]);
  await connector.checkConnection();
  assert.ok((await connector.label(["CX-1"])).byteLength > 0);
  await assert.rejects(connector.label(["CX-1", "CX-2"]), /one parcel at a time/);
});

const booking: CourierBookingRequest = {
  orderReference: "#1001", idempotencyKey: "k1",
  consignee: { name: "Ali Khan", phone: "+92 300 1234567", address1: "House 1", address2: "Street 2, DHA", city: "Lahore" },
  destinationCity: { name: "Lahore" }, codMinor: 250000n, currency: "PKR", pieces: 2, weightGrams: 500,
  productDescription: "2x Shirt", specialInstructions: "Call first",
  shipper: { businessName: "S", contactName: "C", contactPhone: "0300", pickupAddress: "A", originCity: "Karachi" },
  serviceType: "",
};

test("PostEx books with the documented v3 fields and whole-rupee COD", async () => {
  let seen: { url: URL; init?: RequestInit } | undefined;
  const connector = new PostExConnector({ token: "tok", pickupAddressCode: "001" }, async (input, init) => {
    seen = { url: new URL(String(input)), init };
    return Response.json({ statusCode: "200", dist: { trackingNumber: "CX-77", orderStatus: "UnBooked" } });
  });
  const result = await connector.book(booking);
  assert.deepEqual(result, { trackingNumber: "CX-77", labelAvailable: true });
  assert.equal(seen?.init?.method, "POST");
  assert.equal(seen?.url.pathname, "/services/integration/api/order/v3/create-order");
  assert.equal(new Headers(seen?.init?.headers).get("token"), "tok");
  const body = JSON.parse(String(seen?.init?.body));
  assert.deepEqual(body, {
    orderRefNumber: "#1001", invoicePayment: 2500, orderDetail: "2x Shirt", customerName: "Ali Khan",
    customerPhone: "03001234567", deliveryAddress: "House 1, Street 2, DHA", transactionNotes: "Call first",
    cityName: "Lahore", invoiceDivision: 1, items: 2, pickupAddressCode: "001", orderType: "Normal",
  });
});

test("PostEx booking rejects paisa amounts and bad phones before any request", async () => {
  const connector = new PostExConnector("t", async () => { throw new Error("must not be called"); });
  await assert.rejects(connector.book({ ...booking, codMinor: 125099n }), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /whole-rupee/.test(error.message));
  await assert.rejects(connector.book({ ...booking, consignee: { ...booking.consignee, phone: "12345" } }), /mobile number/);
});

test("PostEx booking distinguishes a rejection from an ambiguous failure", async () => {
  const rejected = new PostExConnector("t", async () => Response.json({ statusCode: "400", statusMessage: "Invalid city" }));
  await assert.rejects(rejected.book(booking), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /Invalid city/.test(error.message));
  const serverError = new PostExConnector("t", async () => new Response("boom", { status: 502 }));
  await assert.rejects(serverError.book(booking), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
  const timeout = new PostExConnector("secret-token", async () => { throw new Error("secret-token timeout"); });
  await assert.rejects(timeout.book(booking), (error: unknown) =>
    error instanceof CourierRequestError && error.ambiguous && !error.message.includes("secret-token"));
  const noTracking = new PostExConnector("t", async () => Response.json({ statusCode: "200", dist: {} }));
  await assert.rejects(noTracking.book(booking), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
  const unreadable = new PostExConnector("t", async () => new Response("<html>"));
  await assert.rejects(unreadable.book(booking), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
});

test("PostEx cancels with PUT v1/cancel-order and reports failures", async () => {
  let seen: { url: URL; init?: RequestInit } | undefined;
  const ok = new PostExConnector("t", async (input, init) => {
    seen = { url: new URL(String(input)), init };
    return Response.json({ statusCode: "200", statusMessage: "cancelled" });
  });
  await ok.cancel("CX-1");
  assert.equal(seen?.init?.method, "PUT");
  assert.equal(seen?.url.pathname, "/services/integration/api/order/v1/cancel-order");
  assert.deepEqual(JSON.parse(String(seen?.init?.body)), { trackingNumber: "CX-1" });
  const missing = new PostExConnector("t", async () => Response.json({ statusCode: "404" }));
  await assert.rejects(missing.cancel("CX-1"), /could not find/);
  const denied = new PostExConnector("tok", async () => new Response("", { status: 401 }));
  await assert.rejects(denied.cancel("CX-1"), { message: "PostEx did not authorize this merchant account." });
});

test("PostEx trackMany runs track calls with at most three in flight and keeps partial results", async () => {
  let active = 0, peak = 0;
  const connector = new PostExConnector("t", async (input) => {
    const number = decodeURIComponent(new URL(String(input)).pathname.split("/").pop()!);
    active++; peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    if (number === "CX-5") return Response.json({ statusCode: "404" });
    return Response.json({ statusCode: "200", dist: { trackingNumber: number, transactionStatus: "Delivered" } });
  });
  const results = await connector.trackMany(["CX-1", "CX-2", "CX-3", "CX-4", "CX-5", "CX-1"]);
  assert.ok(peak <= 3 && peak > 1, `peak ${peak}`);
  assert.deepEqual([...results.keys()].sort(), ["CX-1", "CX-2", "CX-3", "CX-4"]);
  assert.equal(results.get("CX-2")?.status, "DELIVERED");
  const denied = new PostExConnector("t", async () => new Response("", { status: 403 }));
  await assert.rejects(denied.trackMany(["CX-1", "CX-2"]), /did not authorize/);
});

test("PostEx maps by status name and leaves unknown names unmapped", async () => {
  const names: Record<string, string | undefined> = {
    "Out For Delivery": "OUT_FOR_DELIVERY", "Out For Return": "RETURN_IN_TRANSIT", Returned: "RETURNED",
    "Delivery Under Review": "DELIVERY_FAILED", "Un-Assigned By Me": undefined, Expired: undefined,
  };
  for (const [name, expected] of Object.entries(names)) {
    const c = new PostExConnector("t", async () => Response.json({ statusCode: "200", dist: { trackingNumber: "CX-1", transactionStatus: name } }));
    assert.equal((await c.track("CX-1")).status, expected, name);
  }
});
