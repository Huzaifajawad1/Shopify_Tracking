import assert from "node:assert/strict";
import { test } from "node:test";
import { CourierHttp, CourierRequestError } from "../../app/services/couriers/http.server";
import { PostExConnector } from "../../app/services/couriers/adapters/postex.server";
import { storableCourierMessage } from "../../app/services/couriers/stored-message";

const booking = {
  orderReference: "#1001", idempotencyKey: "k", destinationCity: { name: "Lahore" }, codMinor: 125000n, currency: "PKR",
  pieces: 1, weightGrams: 500, productDescription: "Shirt", specialInstructions: "",
  consignee: { name: "Test Buyer", phone: "03001234567", address1: "House 1", address2: "", city: "Lahore" },
  shipper: { pickupAddress: "Shop", originCity: "Lahore", contactName: "Owner", contactPhone: "03000000000", businessName: "Store" },
  serviceType: "",
} as never;

function replying(body: unknown, status = 200): typeof fetch {
  return async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function bookingError(body: unknown, status = 200) {
  const connector = new PostExConnector("token", replying(body, status));
  try {
    await connector.book(booking);
  } catch (error) {
    assert.ok(error instanceof CourierRequestError);
    return error;
  }
  assert.fail("booking should have thrown");
}

test("PostEx booking treats a missing or server-error status code as unclear, never a definite refusal", async () => {
  assert.equal((await bookingError({ statusCode: "400", statusMessage: "Invalid city" })).ambiguous, false);
  assert.equal((await bookingError({ dist: { trackingNumber: "X" } })).ambiguous, true);
  assert.equal((await bookingError({ statusCode: "ok" })).ambiguous, true);
  assert.equal((await bookingError({ statusCode: "500" })).ambiguous, true);
});

test("HTTP timeouts and conflicts after a request are unclear", async () => {
  for (const [status, ambiguous] of [[408, true], [409, true], [425, true], [400, false], [503, true]] as const) {
    const http = new CourierHttp("Test", "https://courier.invalid/", replying({}, status), {});
    await assert.rejects(http.json({ path: "book", json: {} }), (error: unknown) =>
      error instanceof CourierRequestError && error.ambiguous === ambiguous);
  }
});

test("stored courier messages mask phone and CNIC digits but keep order numbers", () => {
  assert.equal(storableCourierMessage("Invalid phone 0300-1234567 for #1001"), "Invalid phone *** for #1001");
  assert.equal(storableCourierMessage("CNIC 35202 1234567 1 rejected"), "CNIC *** rejected");
  assert.equal(storableCourierMessage("COD above Rs 99,999 not allowed"), "COD above Rs 99,999 not allowed");
  assert.equal(storableCourierMessage("x".repeat(400)).length, 240);
});
