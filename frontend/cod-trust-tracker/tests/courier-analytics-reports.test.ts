import assert from "node:assert/strict";
import { test } from "node:test";
import { fill, setupGuideText, guideItemIds } from "../app/i18n/setup-guide";
import {
  productKey, returnCsv, returnRate, salesCsv, topProductsPerCourier,
} from "../app/services/courier-analytics-reports";
import { computeGuide, detailText, guideProgress, type SetupFacts } from "../app/services/setup-guide";

test("return rate uses final outcomes and hides small samples", () => {
  assert.equal(returnRate(2, 8, 10), 0.2);
  assert.equal(returnRate(1, 8, 10), null);
  assert.equal(returnRate(0, 0, 1), null);
});

test("product label prefers SKU then title and is capped", () => {
  assert.equal(productKey(" SKU-1 ", "Shirt"), "SKU-1");
  assert.equal(productKey("", "  Blue   shirt "), "Blue shirt");
  assert.equal(productKey(null, ""), "Unnamed item");
  assert.equal(productKey(null, "x".repeat(200)).length, 80);
});

test("top products are limited and ordered per courier", () => {
  const rows = ["a", "b", "c", "d"].map((p, i) => ({ provider: "PostEx", product: p, units: i + 1 }));
  rows.push({ provider: "TCS", product: "z", units: 1 });
  const top = topProductsPerCourier(rows, 2);
  assert.deepEqual(top.get("PostEx")?.map((r) => r.product), ["d", "c"]);
  assert.equal(top.get("TCS")?.length, 1);
});

test("sales CSV keeps money in minor units and neutralises formulas", () => {
  const csv = salesCsv([{
    provider: "PostEx", currency: "PKR", parcels: 2, orders: 2, units: 5, revenueMinor: 125099n,
    codBookedMinor: 100n, codDeliveredMinor: 50n, courierReportedMinor: 20n, bankVerifiedMinor: 10n,
  }], new Map([["PostEx", [{ provider: "PostEx", product: "=HYPERLINK(\"x\")", units: 3 }]]]));
  assert.match(csv, /"PostEx","PKR","2","2","5","125099","100","50","20","10"/);
  assert.match(csv, /"'=HYPERLINK/);
});

test("return CSV has sections and reasons", () => {
  const csv = returnCsv({ courier: [{ key: "TCS", booked: 10, delivered: 6, returned: 3, deliveryFailed: 1, rate: 1 / 3 }] },
    [{ source: "Rider", courier: "TCS", reason: "Customer refused", count: 2 }]);
  assert.match(csv, /"courier","TCS","10","6","3","1","0.3333"/);
  assert.match(csv, /"Rider","TCS","Customer refused","2"/);
});

const empty: SetupFacts = {
  codOrders: 0, codAliases: 0, unmappedGateways: [], accounts: { total: 0, verified: 0, withOriginCity: 0 }, shipperProfiles: 0,
  labelSettingsSaved: false, trackingBrandSaved: false, lookupEnabled: false, activeRiders: 0,
  scopesMissing: ["write_orders"], protectedData: "unknown",
};
const status = (facts: SetupFacts, id: string) => computeGuide(facts).find((i) => i.id === id)!.status;

test("guide covers every item and starts with nothing done", () => {
  const items = computeGuide(empty);
  assert.deepEqual(items.map((i) => i.id), [...guideItemIds]);
  assert.deepEqual(guideProgress(items), { done: 1, total: 8 }); // no unmapped gateways counts as done
  assert.equal(status(empty, "protectedData"), "unknown");
  assert.equal(status(empty, "orderLookup"), "optional");
});

test("guide statuses follow the facts", () => {
  const f: SetupFacts = {
    ...empty, codOrders: 4, unmappedGateways: ["bank deposit"], accounts: { total: 2, verified: 0, withOriginCity: 1 },
    protectedData: "failed", activeRiders: 2, scopesMissing: [],
  };
  assert.equal(status(f, "codPayment"), "done");
  assert.equal(status(f, "gatewayAliases"), "attention");
  assert.equal(status(f, "courierAccount"), "attention");
  assert.equal(status(f, "originCity"), "done");
  assert.equal(status(f, "protectedData"), "attention");
  assert.equal(status(f, "scopes"), "done");
  assert.equal(status(f, "riders"), "done");
  const alias = computeGuide(f).find((i) => i.id === "gatewayAliases")!;
  assert.match(detailText(alias, "en"), /bank deposit/);
  assert.match(detailText(alias, "ur"), /bank deposit/);
});

test("english and urdu text cover the same keys", () => {
  const keys = (value: object): string[] => Object.entries(value).flatMap(([k, v]) => typeof v === "object" ? keys(v).map((s) => `${k}.${s}`) : [k]);
  assert.deepEqual(keys(setupGuideText.ur), keys(setupGuideText.en));
  assert.equal(fill("{done} of {total}", { done: 2, total: 8 }), "2 of 8");
  for (const key of keys(setupGuideText.ur)) assert.ok(key);
});
