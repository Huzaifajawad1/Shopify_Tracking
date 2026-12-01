import assert from "node:assert/strict";
import test from "node:test";
import { MpConnector, mapMpStatus, mpStatusRules } from "../../app/services/couriers/adapters/mp.server";

// One row per currently mapped string family. Case and surrounding text are part of the substring contract.
const mapped: [string, string][] = [
  ["Void", "VOIDED"], ["Consignment VOIDED by shipper", "VOIDED"],
  ["RS-Return to Shipper", "RETURNED"], ["Returned to shipper", "RETURNED"], ["Return delivered to shipper", "RETURNED"],
  ["Return received by shipper", "RETURNED"], ["RS-Anything", "RETURNED"],
  ["Return in process", "RETURN_IN_TRANSIT"], ["Return in progress", "RETURN_IN_TRANSIT"], ["Returning", "RETURN_IN_TRANSIT"],
  ["UNDELIVERED", "DELIVERY_FAILED"], ["Re-attempt requested", "DELIVERY_FAILED"], ["Reattempt", "DELIVERY_FAILED"],
  ["Refused by consignee", "DELIVERY_FAILED"], ["Consignee not responding", "DELIVERY_FAILED"],
  ["Out for Delivery", "OUT_FOR_DELIVERY"],
  ["D-DELIVERED", "DELIVERED"], ["Delivered", "DELIVERED"],
  ["Booked", "BOOKED"], ["BOOKED", "BOOKED"],
  ["Dispatched", "IN_TRANSIT"], ["Arrived at Karachi", "IN_TRANSIT"], ["Departed from Lahore", "IN_TRANSIT"],
  ["Received at hub", "IN_TRANSIT"], ["In Transit", "IN_TRANSIT"], ["Shipment in transit", "IN_TRANSIT"], ["Sorted at HUB", "IN_TRANSIT"],
];

test("M&P status table keeps every mapped string", () => {
  for (const [raw, expected] of mapped) assert.equal(mapMpStatus(raw), expected, raw);
});

test("M&P rule order keeps return and failure texts away from delivered", () => {
  assert.equal(mapMpStatus("Return in process, not delivered"), "RETURN_IN_TRANSIT");
  assert.equal(mapMpStatus("Undelivered"), "DELIVERY_FAILED");
  assert.equal(mapMpStatus("Booked at hub"), "IN_TRANSIT");
  assert.ok(mpStatusRules.every((rule) => rule.name && typeof rule.matches === "function"));
});

test("M&P leaves unknown statuses unmapped and records the raw text", async () => {
  for (const raw of ["Something new", "", "On hold", "Awaiting pickup"]) assert.equal(mapMpStatus(raw), undefined, raw);
  const request: typeof fetch = async () => Response.json([{
    isSuccess: "true", message: "Consignment Number Valid",
    tracking_Details: [{ ConsignmentNumber: "CN1", CNTrackingDetail: [
      { TrackingTagID: "1", TransactionTime: "03/03/2026 09:00:00", Location: "LHE", TrackingStatus: "Awaiting pickup" },
    ] }],
  }]);
  const mp = new MpConnector({ username: "u", password: "p", accountNo: "A", locationId: "1", insertType: "19", returnLocation: "1" }, request);
  const result = await mp.track("CN1");
  assert.equal(result.status, undefined);
  assert.equal(result.rawStatus, "Awaiting pickup");
  assert.equal(result.events?.[0].status, undefined);
});
