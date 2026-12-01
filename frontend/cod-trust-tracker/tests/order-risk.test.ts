import assert from "node:assert/strict";
import test from "node:test";
import { addressMatchKey, assessAddress } from "../app/services/order-risk/address";
import { canonicalCity, knownCities } from "../app/services/order-risk/cities";
import { findDuplicateOrders, lineKey, type DuplicateCandidate } from "../app/services/order-risk/duplicates";
import { summarizeHistory } from "../app/services/order-risk/history";
import { assessName } from "../app/services/order-risk/name";
import { assessPhone, normalizeMobile, phoneHint } from "../app/services/order-risk/phone";
import { defaultRiskSettings, evaluateRisk, riskLevel, validateRiskSettings } from "../app/services/order-risk/rules";

test("phone formats normalize to +92 mobile", () => {
  for (const raw of ["03214587963", "+923214587963", "923214587963", "00923214587963", "0321-458 7963", "+92 321 4587963", "(0321) 458-7963", "+92 (0) 321 4587963"]) {
    const result = assessPhone(raw);
    assert.equal(result.kind, "mobile", raw);
    assert.equal(result.normalized, "+923214587963", raw);
  }
  assert.equal(normalizeMobile("0345 8765432"), "+923458765432");
});

test("landlines are reported but are not mobile", () => {
  for (const raw of ["021-34567890", "042 35761234", "+92 21 34567890", "0512345678", "051-2345678"]) {
    const result = assessPhone(raw);
    assert.equal(result.kind, "landline", raw);
    assert.equal(result.normalized, null);
    assert.deepEqual(result.reasons, ["PHONE_LANDLINE"]);
  }
  assert.equal(normalizeMobile("021-34567890"), null);
});

test("fake, invalid and missing phones are detected", () => {
  for (const raw of ["03000000000", "03331111111", "03001234567", "03459876543", "03211212121", "03444444455"]) {
    assert.equal(assessPhone(raw).kind, "fake", raw);
  }
  for (const raw of ["0300123", "12345", "abcdef", "+1 415 555 2671", "030012345678901"]) {
    assert.equal(assessPhone(raw).kind, "invalid", raw);
  }
  for (const raw of [null, undefined, "", "   "]) assert.equal(assessPhone(raw).kind, "missing");
  assert.equal(assessPhone("0321 5558621").kind, "mobile");
});

test("phone hint shows last two digits only", () => {
  assert.equal(phoneHint("+923001234545"), "••••••••45");
});

test("city list covers major cities and spelling variants", () => {
  assert.ok(knownCities.length >= 130, `only ${knownCities.length} cities`);
  const cases: Record<string, string> = {
    karachi: "Karachi", "KARACHI CITY": "Karachi", Pindi: "Rawalpindi", "Rawal Pindi": "Rawalpindi", Lyallpur: "Faisalabad",
    "D.G. Khan": "Dera Ghazi Khan", "DG Khan": "Dera Ghazi Khan", "d i khan": "Dera Ismail Khan", Lahore: "Lahore",
    "islamabad ": "Islamabad", Peshawar: "Peshawar", Quetta: "Quetta", Hyderabad: "Hyderabad", RYK: "Rahim Yar Khan",
    "wah cantt": "Wah Cantt", Sialkot: "Sialkot", Gujranwala: "Gujranwala", Multan: "Multan", Murree: "Murree",
  };
  for (const [input, expected] of Object.entries(cases)) assert.equal(canonicalCity(input), expected, input);
  assert.equal(canonicalCity("Atlantis"), null);
  assert.equal(canonicalCity(""), null);
  assert.equal(canonicalCity(null), null);
});

test("good Roman Urdu and English addresses score well", () => {
  const goods = [
    { address1: "House 12, Street 4, Gulshan-e-Iqbal Block 13-D", city: "Karachi" },
    { address1: "H# 45-B, Model Town", address2: "Block C, near Faisal Chowk", city: "Lahore" },
    { address1: "Ghar no 7 gali no 3 mohalla Islamabad colony", city: "Rawalpindi" },
    { address1: "Flat 4B, Sea View Apartments, Phase 6 DHA", city: "Karachi" },
    { address1: "Plot 22, Sector I-8/3, Street 5", city: "Islamabad" },
    { address1: "Shop 5, Hall Road Bazar", address2: "Gulberg III", city: "Lahore" },
  ];
  for (const input of goods) {
    const result = assessAddress(input);
    assert.equal(result.quality, "GOOD", `${input.address1} -> ${JSON.stringify(result)}`);
    assert.deepEqual(result.reasons, [], input.address1);
  }
  assert.equal(assessAddress(goods[0]).score, 100);
});

test("weak addresses lose points with explicit reasons", () => {
  const landmark = assessAddress({ address1: "near masjid", city: "Lahore" });
  assert.equal(landmark.quality, "POOR");
  for (const code of ["ADDRESS_TOO_SHORT", "ADDRESS_NO_HOUSE_NUMBER", "ADDRESS_NO_AREA", "ADDRESS_LANDMARK_ONLY"]) {
    assert.ok(landmark.reasons.includes(code), code);
  }

  const noCity = assessAddress({ address1: "House 12, Street 4, Gulshan-e-Iqbal Block 13-D", city: "" });
  assert.deepEqual(noCity.reasons, ["CITY_MISSING"]);
  assert.equal(noCity.quality, "GOOD");

  const unknownCity = assessAddress({ address1: "House 12, Street 4, Gulshan Block 13", city: "Gotham" });
  assert.deepEqual(unknownCity.reasons, ["CITY_UNKNOWN"]);

  const noNumber = assessAddress({ address1: "Gulshan-e-Iqbal Block Karachi main road", city: "Karachi" });
  assert.deepEqual(noNumber.reasons, ["ADDRESS_NO_HOUSE_NUMBER"]);

  const noArea = assessAddress({ address1: "House 12 and the big green gate", city: "Lahore" });
  assert.deepEqual(noArea.reasons, ["ADDRESS_NO_AREA"]);

  const pobox = assessAddress({ address1: "P.O. Box 1234", city: "Karachi" });
  assert.ok(pobox.reasons.includes("ADDRESS_PO_BOX"));
  assert.ok(!pobox.reasons.includes("ADDRESS_LANDMARK_ONLY"));

  const gibberish = assessAddress({ address1: "asdfasdf", city: "Lahore" });
  assert.ok(gibberish.reasons.includes("ADDRESS_GIBBERISH"));
  assert.equal(gibberish.quality, "POOR");
  assert.equal(assessAddress({ address1: "test", city: "Karachi" }).quality, "POOR");
  assert.equal(assessAddress({ address1: "", city: "" }).quality, "POOR");
  assert.equal(assessAddress({ address1: "xxxxxxxxxxxxxxx", city: "Karachi" }).quality, "POOR");
  assert.equal(assessAddress({ address1: "opposite jamia masjid, samne school", city: "Multan" }).quality, "POOR");
  assert.ok(assessAddress({ address1: "Karachi", city: "Karachi" }).score < 40);
});

test("a landmark beside a real street address is not penalized as landmark only", () => {
  const result = assessAddress({ address1: "House 9, Street 2, near Jamia Masjid, Johar Town", city: "Lahore" });
  assert.equal(result.quality, "GOOD");
});

test("address match key tolerates spelling variants and rejects thin addresses", () => {
  const a = addressMatchKey({ address1: "House No. 12, Street 4, Gulshan-e-Iqbal Block 13-D", city: "Karachi" });
  const b = addressMatchKey({ address1: "house 12 gali 4 gulshan-e-iqbal blk 13 d", city: "KARACHI CITY" });
  assert.ok(a);
  assert.equal(a, b);
  const c = addressMatchKey({ address1: "House 13, Street 4, Gulshan-e-Iqbal Block 13-D", city: "Karachi" });
  assert.notEqual(a, c);
  assert.equal(addressMatchKey({ address1: "near masjid", city: "Lahore" }), null);
  assert.equal(addressMatchKey({ address1: "", city: "Lahore" }), null);
});

test("name quality", () => {
  assert.deepEqual(assessName("Muhammad Ali Khan").reasons, []);
  assert.deepEqual(assessName("Ayesha").reasons, []);
  assert.deepEqual(assessName("A").reasons, ["NAME_TOO_SHORT"]);
  assert.ok(assessName("12345").reasons.includes("NAME_HAS_DIGITS"));
  assert.ok(assessName("Ali 786").reasons.includes("NAME_HAS_DIGITS"));
  assert.ok(assessName("test").reasons.includes("NAME_PLACEHOLDER"));
  assert.ok(assessName("Test Test").reasons.includes("NAME_PLACEHOLDER"));
  assert.ok(assessName("asdf").reasons.includes("NAME_PLACEHOLDER"));
  assert.ok(assessName("aaaaaa").reasons.includes("NAME_PLACEHOLDER"));
  assert.ok(assessName(null).reasons.includes("NAME_TOO_SHORT"));
  assert.deepEqual(assessName("محمد علی").reasons, []);
});

const base = new Date("2026-11-20T10:00:00Z");
const hours = (n: number) => new Date(base.getTime() + n * 3_600_000);
function order(id: string, overrides: Partial<DuplicateCandidate> = {}): DuplicateCandidate {
  return { orderId: id, phoneRef: "p1", addressRef: "a1", lineKeys: [lineKey({ variantId: "v1", title: "Shirt" })], orderDate: base, cancelled: false, ...overrides };
}

test("line keys prefer variant, then sku, then title", () => {
  assert.equal(lineKey({ variantId: "gid://v/1", sku: "A", title: "x" }), "v:gid://v/1");
  assert.equal(lineKey({ sku: " ABC ", title: "x" }), "s:abc");
  assert.equal(lineKey({ title: "  Red   Shirt " }), "t:red shirt");
});

test("duplicates match on phone or address with overlapping items inside the window", () => {
  const current = order("o1");
  assert.deepEqual(findDuplicateOrders(current, [order("o2", { orderDate: hours(-47) })]).map((m) => [m.orderId, m.matchedOn]), [["o2", "phone+address"]]);
  assert.equal(findDuplicateOrders(current, [order("o2", { orderDate: hours(-49) })]).length, 0);
  assert.equal(findDuplicateOrders(current, [order("o2", { orderDate: hours(-49) })], 72).length, 1);
  assert.equal(findDuplicateOrders(current, [order("o2", { cancelled: true })]).length, 0);
  assert.equal(findDuplicateOrders(current, [order("o1")]).length, 0);
  assert.equal(findDuplicateOrders(current, [order("o2", { lineKeys: ["v:other"] })]).length, 0);
  assert.equal(findDuplicateOrders(current, [order("o2", { lineKeys: [] })]).length, 0);
  assert.equal(findDuplicateOrders(order("o1", { lineKeys: [] }), [order("o2")]).length, 0);
  assert.equal(findDuplicateOrders(order("o1", { cancelled: true }), [order("o2")]).length, 0);
  assert.equal(findDuplicateOrders(current, [order("o2", { phoneRef: "p2", addressRef: "a2" })]).length, 0);
  assert.equal(findDuplicateOrders(current, [order("o2", { phoneRef: "p2" })])[0].matchedOn, "address");
  assert.equal(findDuplicateOrders(current, [order("o2", { addressRef: "a2" })])[0].matchedOn, "phone");
  assert.equal(findDuplicateOrders(order("o1", { phoneRef: null, addressRef: null }), [order("o2", { phoneRef: null, addressRef: null })]).length, 0);
  // Orders after the current order inside the window also count (the later order is the duplicate).
  assert.equal(findDuplicateOrders(current, [order("o3", { orderDate: hours(10) })]).length, 1);
});

test("buyer history is derived from shipment statuses", () => {
  const history = summarizeHistory([
    { cancelled: false, shipmentStatuses: ["DELIVERED"] },
    { cancelled: false, shipmentStatuses: ["RETURNED"] },
    { cancelled: false, shipmentStatuses: ["RETURN_IN_TRANSIT"] },
    { cancelled: true, shipmentStatuses: ["VOIDED"] },
    { cancelled: false, shipmentStatuses: ["VOIDED", "DELIVERED"] },
    { cancelled: false, shipmentStatuses: ["IN_TRANSIT"] },
    { cancelled: false, shipmentStatuses: [] },
  ]);
  assert.deepEqual(history, { orders: 7, delivered: 2, returned: 2, cancelled: 1 });
});

const cleanInput = {
  phone: assessPhone("03214587963"),
  nameReasons: [] as string[],
  address: assessAddress({ address1: "House 12, Street 4, Gulshan-e-Iqbal Block 13-D", city: "Karachi" }),
  duplicates: [],
  history: null,
  blocked: false,
};

test("clean first order is low risk", () => {
  const result = evaluateRisk(cleanInput);
  assert.equal(result.level, "LOW");
  assert.equal(result.score, 0);
  assert.deepEqual(result.reasons, []);
  assert.equal(evaluateRisk({ ...cleanInput, customerOrders: 1 }).reasons[0], "FIRST_TIME_BUYER");
});

test("rules combine into medium and high levels", () => {
  assert.equal(riskLevel(29), "LOW");
  assert.equal(riskLevel(30), "MEDIUM");
  assert.equal(riskLevel(60), "HIGH");

  const dup = evaluateRisk({ ...cleanInput, duplicates: [{ orderId: "o2", matchedOn: "phone", sharedLines: ["v:1"] }] });
  assert.equal(dup.level, "MEDIUM");
  assert.deepEqual(dup.reasons, ["DUPLICATE_ORDER"]);

  const fake = evaluateRisk({ ...cleanInput, phone: assessPhone("03001234567") });
  assert.equal(fake.level, "MEDIUM");
  const fakeAndBad = evaluateRisk({
    ...cleanInput, phone: assessPhone("03001234567"), nameReasons: ["NAME_PLACEHOLDER"],
    address: assessAddress({ address1: "near masjid", city: "Lahore" }),
  });
  assert.equal(fakeAndBad.level, "HIGH");
  assert.ok(fakeAndBad.reasons.includes("PHONE_FAKE") && fakeAndBad.reasons.includes("ADDRESS_POOR") && fakeAndBad.reasons.includes("NAME_PLACEHOLDER"));

  const landline = evaluateRisk({ ...cleanInput, phone: assessPhone("021-34567890") });
  assert.deepEqual(landline.reasons, ["PHONE_LANDLINE"]);
  assert.equal(landline.level, "LOW");

  const blocked = evaluateRisk({ ...cleanInput, blocked: true });
  assert.equal(blocked.level, "HIGH");
  assert.equal(blocked.score, 100);
});

test("repeat refusers use the configured ratio and minimum orders", () => {
  const history = { orders: 4, delivered: 1, returned: 2, cancelled: 1 };
  assert.deepEqual(evaluateRisk({ ...cleanInput, history }).reasons, ["REPEAT_REFUSER"]);
  assert.equal(evaluateRisk({ ...cleanInput, history }).level, "MEDIUM");
  const strict = { ...defaultRiskSettings, highRiskReturnRatio: 0.8 };
  assert.deepEqual(evaluateRisk({ ...cleanInput, history }, strict).reasons, []);
  const needsMore = { ...defaultRiskSettings, minOrdersForRatio: 5 };
  assert.deepEqual(evaluateRisk({ ...cleanInput, history }, needsMore).reasons, []);
  assert.deepEqual(evaluateRisk({ ...cleanInput, history: { orders: 1, delivered: 0, returned: 1, cancelled: 0 } }, needsMore).reasons, ["PRIOR_RETURN"]);
  assert.deepEqual(evaluateRisk({ ...cleanInput, history: { orders: 4, delivered: 4, returned: 0, cancelled: 0 } }).reasons, ["TRUSTED_BUYER"]);
  const refuserWithBadAddress = evaluateRisk({
    ...cleanInput, history, address: assessAddress({ address1: "near masjid", city: "Lahore" }),
  });
  assert.equal(refuserWithBadAddress.level, "HIGH");
});

test("auto-hold only recommends holding high risk orders when enabled", () => {
  const high = { ...cleanInput, blocked: true };
  assert.equal(evaluateRisk(high).holdRecommended, false);
  assert.equal(evaluateRisk(high, { ...defaultRiskSettings, autoHoldHigh: true }).holdRecommended, true);
  assert.equal(evaluateRisk(cleanInput, { ...defaultRiskSettings, autoHoldHigh: true }).holdRecommended, false);
});

test("settings validation", () => {
  assert.deepEqual(
    validateRiskSettings({ duplicateWindowHours: "72", highRiskReturnRatio: "0.4", minOrdersForRatio: "3", autoHoldHigh: "on" }),
    { duplicateWindowHours: 72, highRiskReturnRatio: 0.4, minOrdersForRatio: 3, autoHoldHigh: true },
  );
  assert.throws(() => validateRiskSettings({ duplicateWindowHours: "0", highRiskReturnRatio: 0.5, minOrdersForRatio: 2, autoHoldHigh: false }));
  assert.throws(() => validateRiskSettings({ duplicateWindowHours: 48, highRiskReturnRatio: 1.5, minOrdersForRatio: 2, autoHoldHigh: false }));
  assert.throws(() => validateRiskSettings({ duplicateWindowHours: 48, highRiskReturnRatio: 0.5, minOrdersForRatio: 2.5, autoHoldHigh: false }));
});
