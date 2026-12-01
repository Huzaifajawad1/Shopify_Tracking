import assert from "node:assert/strict";
import test from "node:test";
import { CallCourierConnector } from "../../app/services/couriers/adapters/call-courier.server";
import { CourierRequestError } from "../../app/services/couriers/http.server";
import { courierProviders } from "../../app/services/couriers/providers";

const row = (cn: string, desc: string, date: string) => ({
  ConsignmentNo: cn, ConsigneeName: "Private Buyer", ConsigneeAddress: "Private Street", ContactNo: "03001234567",
  ConsigneeCity: "Lahore", OperationDesc: desc, ProcessDescForPortal: desc.toUpperCase(), TransactionDate: date, codAmount: 100,
});

test("Call Courier tracks by CN, keeps only status and time, and never returns buyer data", async () => {
  let seen: URL | undefined;
  const connector = new CallCourierConnector({}, async (input, init) => {
    seen = new URL(String(input));
    assert.equal(new Headers(init?.headers).get("token"), null);
    return Response.json([row("CC1", "Out for Delivery", "2026-12-02T09:00:00"), row("CC1", "Booked", "2026-12-01T10:00:00")]);
  });
  const result = await connector.track("CC1");
  assert.equal(seen?.href, "https://cod.callcourier.com.pk/api/CallCourier/GetTackingHistory?cn=CC1");
  assert.equal(result.status, "OUT_FOR_DELIVERY");
  assert.equal(result.events?.length, 2);
  assert.equal(result.events?.[0].status, "BOOKED");
  assert.equal(result.events?.[0].occurredAt.toISOString(), "2026-12-01T05:00:00.000Z");
  const text = JSON.stringify(result);
  for (const pii of ["Private", "03001234567", "Lahore"]) assert.ok(!text.includes(pii), pii);
  assert.equal("book" in connector, false);
});

test("Call Courier rejects a mismatched or missing CN and keeps unknown statuses unmapped", async () => {
  const wrong = new CallCourierConnector({}, async () => Response.json([row("CC9", "Booked", "2026-12-01 10:00:00")]));
  await assert.rejects(wrong.track("CC1"), /no tracking/);
  const empty = new CallCourierConnector({}, async () => Response.json([]));
  await assert.rejects(empty.track("CC1"), /no tracking/);
  const odd = new CallCourierConnector({}, async () => Response.json([row("CC1", "Held at hub", "01/12/2026 3:00 PM")]));
  const result = await odd.track("CC1");
  assert.equal(result.status, undefined);
  assert.equal(result.rawStatus, "HELD AT HUB");
  assert.equal(result.events?.[0].occurredAt.toISOString(), "2026-12-01T10:00:00.000Z");
  const html = new CallCourierConnector({}, async () => new Response("<html>"));
  await assert.rejects(html.track("CC1"), (error: unknown) => error instanceof CourierRequestError);
  const denied = new CallCourierConnector({}, async () => new Response("", { status: 403 }));
  await assert.rejects(denied.track("CC1"), /did not authorize/);
});

test("Call Courier checkConnection reads the public city list and the registry says track only", async () => {
  const ok = new CallCourierConnector({}, async (input) => {
    assert.ok(String(input).endsWith("/GetCityList"));
    return Response.json([{ CityID: 1, CityName: "Lahore" }]);
  });
  await ok.checkConnection();
  await assert.rejects(new CallCourierConnector({}, async () => Response.json([])).checkConnection(), /city list/);
  assert.deepEqual(courierProviders.CALL_COURIER.capabilities, ["track"]);
  assert.equal(courierProviders.CALL_COURIER.apiEvidence, "secondary");
});
