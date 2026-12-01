import assert from "node:assert/strict";
import test from "node:test";
import { TcsConnector } from "../../app/services/couriers/adapters/tcs.server";
import { TraxConnector } from "../../app/services/couriers/adapters/trax.server";
import { CourierRequestError } from "../../app/services/couriers/http.server";
import {
  courierProviders, courierSignupLinks, normalizeApiBaseUrl,
} from "../../app/services/couriers/providers";
import { adapterFactories } from "../../app/services/couriers/registry.server";
import { parseSettings } from "../../app/services/logistics/courier-accounts.server";

function recorder(reply: () => Response) {
  const urls: URL[] = [];
  const request: typeof fetch = async (input) => {
    urls.push(new URL(String(input)));
    return reply();
  };
  return { urls, request };
}

test("normalizeApiBaseUrl defaults to production and accepts only documented hosts over https", () => {
  assert.deepEqual(normalizeApiBaseUrl("TRAX", ""), { ok: true, url: "https://sonic.pk/api/" });
  assert.deepEqual(normalizeApiBaseUrl("TRAX", "https://app.sonic.pk/api"), { ok: true, url: "https://app.sonic.pk/api/" });
  assert.deepEqual(normalizeApiBaseUrl("TCS", undefined), { ok: true, url: "https://ociconnect.tcscourier.com/" });
  assert.deepEqual(normalizeApiBaseUrl("TCS", " https://devconnect.tcscourier.com "), { ok: true, url: "https://devconnect.tcscourier.com/" });
  for (const [provider, bad] of [
    ["TRAX", "https://evil.example/api/"], ["TRAX", "http://sonic.pk/api/"], ["TRAX", "https://sonic.pk.evil.example/api/"],
    ["TRAX", "https://sonic.pk@evil.example/api/"], ["TRAX", "https://user:pw@sonic.pk/api/"], ["TRAX", "https://sonic.pk:8443/api/"],
    ["TRAX", "https://sonic.pk/other/"], ["TRAX", "https://sonic.pk/api/?x=1"], ["TRAX", "https://sonic.pk/api/#x"],
    ["TRAX", "https://devconnect.tcscourier.com/"], ["TRAX", "not a url"], ["TCS", "https://sonic.pk/"],
    ["TCS", "https://ociconnect.tcscourier.com/auth/"], ["POSTEX", "https://merchant.postex.pk/"],
  ] as const) {
    assert.equal(normalizeApiBaseUrl(provider, bad).ok, false, `${provider} ${bad}`);
  }
});

test("TCS and Trax use the saved API address and default to production", async () => {
  const trax = recorder(() => Response.json({ status: 0, cities: [{ id: 1, name: "Karachi" }] }));
  await new TraxConnector({ apiKey: "k" }, trax.request).checkConnection();
  assert.equal(trax.urls[0].origin + trax.urls[0].pathname, "https://sonic.pk/api/cities");
  const traxTest = recorder(() => Response.json({ status: 0, cities: [{ id: 1, name: "Karachi" }] }));
  await new TraxConnector({ apiKey: "k" }, traxTest.request, { apiBaseUrl: "https://app.sonic.pk/api/" }).checkConnection();
  assert.equal(traxTest.urls[0].origin + traxTest.urls[0].pathname, "https://app.sonic.pk/api/cities");

  const tcs = recorder(() => Response.json({ result: { accessToken: "t" }, accesstoken: "e" }));
  await new TcsConnector({ bearerToken: "b", username: "u", password: "p" }, tcs.request, { apiBaseUrl: "https://devconnect.tcscourier.com/" }).checkConnection();
  assert.equal(tcs.urls[0].host, "devconnect.tcscourier.com");
  const tcsLive = recorder(() => Response.json({ accesstoken: "e" }));
  await new TcsConnector({ bearerToken: "b", username: "u", password: "p" }, tcsLive.request).checkConnection();
  assert.equal(tcsLive.urls[0].host, "ociconnect.tcscourier.com");
});

test("a stored foreign host is refused before any request, never silently replaced by production", () => {
  const never = recorder(() => Response.json({}));
  assert.throws(() => new TraxConnector({ apiKey: "k" }, never.request, { apiBaseUrl: "https://evil.example/api/" }), CourierRequestError);
  assert.throws(() => new TcsConnector({}, never.request, { apiBaseUrl: "https://evil.example/" }), CourierRequestError);
  assert.equal(never.urls.length, 0);
  const factory = adapterFactories.TCS!;
  assert.throws(() => factory({}, never.request, { apiBaseUrl: "https://evil.example/" }), /not allowed/);
});

test("saving settings rejects a foreign host and ignores the field for other couriers", () => {
  assert.throws(() => parseSettings("TRAX", { apiBaseUrl: "https://evil.example/api/" }), /https address/);
  assert.equal(parseSettings("TRAX", { apiBaseUrl: "https://app.sonic.pk/api" }).apiBaseUrl, "https://app.sonic.pk/api/");
  assert.equal(parseSettings("TRAX", {}).apiBaseUrl, undefined);
  assert.equal(parseSettings("POSTEX", { apiBaseUrl: "https://evil.example/" }).apiBaseUrl, undefined);
  assert.ok(courierProviders.TCS.settingsFields.includes("apiBaseUrl"));
  assert.ok(!(courierProviders.POSTEX.settingsFields as readonly string[]).includes("apiBaseUrl"));
});

test("provider links point at the sources named in the readiness report", () => {
  assert.equal(courierProviders.POSTEX.sourceUrl, "https://merchant-api-guide.s3.ap-south-1.amazonaws.com/PostEx-COD_API_Integration_Guide_V4.1.9.pdf");
  const links = new Map<string, string>(courierSignupLinks.map((link) => [link.provider, link.url]));
  assert.equal(links.get("MP"), "https://www.mulphilog.com/cash-on-delivery/corporate");
  assert.equal(courierProviders.MP.merchantPortal, "https://mnpcourier.com/cplight");
  assert.equal(courierProviders.TCS.sourceUrl, "https://envio.tcscourier.com/COD-API-UserManual.pdf");
  assert.equal(links.get("TRAX"), "https://sonic.pk/cod/register");
  assert.equal(courierProviders.TRAX.merchantPortal, "https://sonic.pk/cod/login");
  assert.equal(courierProviders.LEOPARDS.duplicateLookup, true);
});
