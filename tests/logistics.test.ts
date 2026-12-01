import assert from "node:assert/strict";
import { test } from "node:test";
import { PostExConnector } from "../app/services/couriers/postex.server";
import {
  minorAmount, parseShipmentCsv, parseTrackingCsv, shipmentTimestamp, trackingReference,
} from "../app/services/logistics/inputs";
import {
  nextShipmentStatuses, shipmentEventCanApply,
} from "../app/services/logistics/shipment-status";

test("shipment imports normalize account references and keep PKR amounts exact", () => {
  assert.deepEqual(parseShipmentCsv(
    "order_ref,tracking_number,cod_minor,pieces\n#71,cx-12345,125099,2\n",
  ), [{ orderRef: "#71", trackingNumber: "CX-12345", codMinor: 125099n, pieces: 2, row: 2 }]);
  assert.equal(minorAmount("0"), 0n);
  assert.equal(minorAmount(""), undefined);
  assert.throws(() => minorAmount("12.25"), /integer minor units/);
  assert.throws(() => trackingReference("abc../x"), /tracking number/);
  assert.throws(() => parseShipmentCsv("order_ref,tracking_number,cod_minor,pieces\n#72,ABC,100,0"), /Row 2.*1 to 100/);
});

test("tracking import requires carrier-owned event references and ordered timestamps", () => {
  const valid = "tracking_number,status,occurred_at,reference\nCX-12345,DELIVERY_FAILED,2026-10-24T14:30:00+05:00,EVENT-2";
  const [row] = parseTrackingCsv(valid);
  assert.equal(row.occurredAt.toISOString(), "2026-10-24T09:30:00.000Z");
  assert.equal(row.reference, "EVENT-2");
  assert.throws(() => parseTrackingCsv(valid.replace("EVENT-2", "")), /event reference/);
  assert.throws(() => parseTrackingCsv(valid.replace("DELIVERY_FAILED", "VOIDED")), /shipment controls/);
  assert.throws(() => shipmentTimestamp("2026-02-30T10:00:00+05:00"), /valid timestamp/);
  assert.throws(() => shipmentTimestamp("2026-10-24T10:00:00"), /timezone/);
});

test("shipment state cannot regress or transform delivery into a warehouse receipt", () => {
  const previous = new Date("2026-10-24T09:00:00.000Z");
  const now = new Date("2026-10-24T09:30:00.000Z");
  assert.equal(shipmentEventCanApply("OUT_FOR_DELIVERY", previous, "DELIVERY_FAILED", now), true);
  assert.equal(shipmentEventCanApply("DELIVERY_FAILED", previous, "REATTEMPT_REQUESTED", now), true);
  assert.equal(shipmentEventCanApply("REATTEMPT_REQUESTED", previous, "DELIVERED", now), true);
  assert.equal(shipmentEventCanApply("IN_TRANSIT", now, "DELIVERED", previous), false);
  assert.equal(shipmentEventCanApply("DELIVERED", previous, "RETURNED", now), false);
  assert.deepEqual(nextShipmentStatuses("VOIDED"), []);
});

test("PostEx sends the merchant token as a header on fixed API requests and maps only known values", async () => {
  const requests: { url: URL; init?: RequestInit }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    requests.push({ url: new URL(String(input)), init });
    return Response.json({
      statusCode: "200",
      dist: { trackingNumber: "CX-12345", transactionStatus: "Attempted", customerName: "ignored" },
    });
  };
  const client = new PostExConnector("fixture-merchant-token", fakeFetch);
  assert.deepEqual(await client.track("CX-12345"), { rawStatus: "Attempted", status: "DELIVERY_FAILED" });
  const [{ url, init }] = requests;
  assert.equal(url.href, "https://api.postex.pk/services/integration/api/order/v1/track-order/CX-12345");
  assert.equal(new Headers(init?.headers).get("token"), "fixture-merchant-token");
  assert.equal(init?.redirect, "error");
  assert.equal(url.search, "");

  const unmapped = new PostExConnector("x", async () => Response.json({
    statusCode: "200", dist: { trackingNumber: "CX-12345", transactionStatus: "constructor" },
  }));
  assert.equal((await unmapped.track("CX-12345")).status, undefined);
});

test("PostEx rejects mismatched tracking and keeps remittance separate from bank data", async () => {
  const result = {
    statusCode: 200,
    dist: {
      trackingNumber: "CX-12345", settle: true,
      settlementDate: "2026-10-24", cprNumber_1: 1234, cprNumber_2: "",
    },
  };
  const client = new PostExConnector("x", async () => Response.json(result));
  assert.deepEqual(await client.paymentStatus("CX-12345"), {
    settledByProvider: true, settlementDate: "2026-10-24", upfrontReference: "1234", reserveReference: null,
  });
  await assert.rejects(client.paymentStatus("CX-99999"), /different tracking number/);

  const failed = new PostExConnector("private", async () => Response.json({ detail: "private" }, { status: 403 }));
  await assert.rejects(failed.track("CX-12345"), { message: "PostEx did not authorize this merchant account." });
});

test("PostEx label responses must contain PDF bytes", async () => {
  const wrong = new PostExConnector("x", async () => new Response("<html>denied</html>"));
  await assert.rejects(wrong.label("CX-12345"), /PDF label/);

  const valid = new PostExConnector("x", async (input) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/services/integration/api/order/v1/get-invoice");
    assert.equal(url.searchParams.get("trackingNumbers"), "CX-12345");
    return new Response("%PDF-1.4\nfixture");
  });
  assert.equal(Buffer.from(await valid.label("CX-12345")).toString(), "%PDF-1.4\nfixture");
});
