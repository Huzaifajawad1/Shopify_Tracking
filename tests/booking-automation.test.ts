import assert from "node:assert/strict";
import test from "node:test";
import { matchCity, normalizeCity, toMatchable } from "../app/services/couriers/automation/city-match";
import {
  RuleInputError, conditionsMatch, evaluateRules, parseRuleConditions, serializeConditions, type BookingRuleDef, type RuleOrder,
} from "../app/services/couriers/automation/rules";
import { bookingTags } from "../app/services/couriers/automation/tags.server";
import { trackingMessage, whatsappDigits, whatsappUrl } from "../app/services/couriers/automation/whatsapp";

const list = (...names: string[]) => names.map((name, index) => toMatchable({ code: String(index + 1), name })!);
const matchedName = (result: ReturnType<typeof matchCity>) => result.status === "matched" ? result.city.name : result.status;

test("city names normalize case, punctuation, diacritics and spaces", () => {
  assert.equal(normalizeCity("  D.G.  Khan "), "d g khan");
  assert.equal(normalizeCity("Karāchi-City"), "karachi city");
  assert.equal(normalizeCity(null), "");
});

test("city matching prefers exact, then alias, then variants, then a unique prefix", () => {
  const cities = list("Karachi", "Lahore", "Rawalpindi", "Islamabad", "Faisalabad", "Dera Ghazi Khan", "Gujranwala", "Gujrat");
  assert.equal(matchedName(matchCity("LAHORE ", cities)), "Lahore");
  assert.equal(matchedName(matchCity("Pindi", cities)), "Rawalpindi");
  assert.equal(matchedName(matchCity("Isb", cities)), "Islamabad");
  assert.equal(matchedName(matchCity("Lyallpur", cities)), "Faisalabad");
  assert.equal(matchedName(matchCity("D.G. Khan", cities)), "Dera Ghazi Khan");
  assert.equal(matchedName(matchCity("Gujran", cities)), "Gujranwala");
  const aliasResult = matchCity("Gulberg", cities, new Map([["gulberg", "2"]]));
  assert.ok(aliasResult.status === "matched" && aliasResult.kind === "alias" && aliasResult.city.name === "Lahore");
  // An exact match wins over an alias that points elsewhere.
  const exact = matchCity("Lahore", cities, new Map([["lahore", "1"]]));
  assert.ok(exact.status === "matched" && exact.kind === "exact");
});

test("ambiguous and unknown cities stay unmatched and are never guessed", () => {
  const cities = list("Gujranwala", "Gujrat", "Karachi");
  const guj = matchCity("Gujr", cities);
  assert.ok(guj.status === "unmatched" && guj.reason === "ambiguous" && guj.candidates.length === 2);
  const none = matchCity("Atlantis", cities);
  assert.ok(none.status === "unmatched" && none.reason === "none");
  assert.ok(matchCity("", cities).status === "unmatched");
  const duplicate = matchCity("Karachi", list("Karachi", "Karachi"));
  assert.ok(duplicate.status === "unmatched" && duplicate.reason === "ambiguous");
  const stale = matchCity("Gulberg", cities, new Map([["gulberg", "99"]]));
  assert.equal(stale.status, "unmatched");
});

test("Karachi East falls back to Karachi only when the courier has no closer match", () => {
  assert.equal(matchedName(matchCity("Karachi East", list("Karachi", "Lahore"))), "Karachi");
  assert.equal(matchedName(matchCity("Karachi East", list("Karachi", "Karachi East"))), "Karachi East");
  assert.equal(matchedName(matchCity("Karachi East", list("Karachi", "Karachi East Zone"))), "Karachi East Zone");
  assert.equal(matchedName(matchCity("Karachi East", list("Lahore"))), "unmatched");
});

const order = (overrides: Partial<RuleOrder> = {}): RuleOrder => ({
  paymentMethod: "COD", city: "Lahore", totalMinor: 250000n, riskLevel: "LOW", codConfirmed: true, ...overrides,
});
const conditions = (input: unknown) => parseRuleConditions(input);
const rule = (id: string, priority: number, input: unknown, extra: Partial<BookingRuleDef> = {}): BookingRuleDef => ({
  id, priority, enabled: true, name: id, conditions: conditions(input), accountId: `acc-${id}`, autoBook: true, ...extra,
});

test("rule conditions are validated and unknown keys are rejected", () => {
  assert.deepEqual(conditions({}), {
    paymentMethod: "ANY", citiesInclude: [], citiesExclude: [], minTotalMinor: null, maxTotalMinor: null, maxRiskLevel: null, requireCodConfirmed: false,
  });
  assert.throws(() => conditions({ tags: ["vip"] }), RuleInputError);
  assert.throws(() => conditions({ paymentMethod: "CARD" }), /COD, PREPAID or ANY/);
  assert.throws(() => conditions({ maxRiskLevel: "SEVERE" }), /LOW, MEDIUM or HIGH/);
  assert.throws(() => conditions({ minTotalMinor: "12.5" }), /whole number/);
  assert.throws(() => conditions({ minTotalMinor: 500, maxTotalMinor: 100 }), /cannot exceed/);
  assert.throws(() => conditions({ citiesInclude: [1] }), /city names/);
  assert.throws(() => conditions(null), RuleInputError);
  const parsed = conditions({ citiesInclude: "Lahore, Pindi,", minTotalMinor: "100000", maxRiskLevel: "" });
  assert.deepEqual(parsed.citiesInclude, ["Lahore", "Pindi"]);
  assert.equal(parsed.maxRiskLevel, null);
  assert.deepEqual(conditions(serializeConditions(parsed)), parsed);
});

test("rule conditions check payment, cities, totals, risk and COD confirmation", () => {
  assert.equal(conditionsMatch(conditions({ paymentMethod: "PREPAID" }), order()), false);
  assert.equal(conditionsMatch(conditions({ citiesInclude: ["Pindi"] }), order({ city: "Rawalpindi" })), true);
  assert.equal(conditionsMatch(conditions({ citiesInclude: ["Lahore"] }), order({ city: null })), false);
  assert.equal(conditionsMatch(conditions({ citiesExclude: ["lahore"] }), order()), false);
  assert.equal(conditionsMatch(conditions({ minTotalMinor: 250000 }), order()), true);
  assert.equal(conditionsMatch(conditions({ minTotalMinor: 250001 }), order()), false);
  assert.equal(conditionsMatch(conditions({ maxTotalMinor: 249999 }), order()), false);
  assert.equal(conditionsMatch(conditions({ maxRiskLevel: "MEDIUM" }), order({ riskLevel: "MEDIUM" })), true);
  assert.equal(conditionsMatch(conditions({ maxRiskLevel: "MEDIUM" }), order({ riskLevel: "HIGH" })), false);
  assert.equal(conditionsMatch(conditions({ maxRiskLevel: "HIGH" }), order({ riskLevel: null })), false, "no assessment is not eligible");
  assert.equal(conditionsMatch(conditions({}), order({ riskLevel: null })), true);
  assert.equal(conditionsMatch(conditions({ requireCodConfirmed: true }), order({ codConfirmed: false })), false);
  assert.equal(conditionsMatch(conditions({ requireCodConfirmed: true }), order({ paymentMethod: "PREPAID", codConfirmed: false })), true);
});

test("the first enabled rule by priority decides, including suggest-only rules", () => {
  const rules = [
    rule("c", 30, {}),
    rule("a", 10, { paymentMethod: "PREPAID" }),
    rule("b", 20, { citiesInclude: ["Lahore"] }, { autoBook: false }),
    rule("off", 5, {}, { enabled: false }),
  ];
  const hit = evaluateRules(rules, order());
  assert.equal(hit?.id, "b");
  assert.equal(hit?.autoBook, false);
  assert.equal(evaluateRules(rules, order({ paymentMethod: "PREPAID" }))?.id, "a");
  assert.equal(evaluateRules([rule("x", 1, { citiesInclude: ["Quetta"] })], order()), null);
  assert.equal(evaluateRules([rule("t2", 5, {}), rule("t1", 5, {})], order())?.id, "t1", "ties break by id");
});

test("order tags follow Shopify limits", () => {
  assert.deepEqual(bookingTags("POSTEX", "CX-12345"), ["courier:postex", "cn:CX-12345"]);
  const [, cn] = bookingTags("LEOPARDS", `AB,CD ${"9".repeat(60)}`);
  assert.ok(cn.length <= 39 && !cn.includes(",") && !cn.includes(" "));
});

test("WhatsApp links are built from a typed number and carry no stored number", () => {
  assert.equal(whatsappDigits("0300-1234567"), "923001234567");
  assert.equal(whatsappDigits("+92 300 1234567"), "923001234567");
  assert.equal(whatsappDigits("0092 300 1234567"), "923001234567");
  assert.equal(whatsappDigits("12345"), null);
  assert.equal(whatsappDigits("+44 7700 900123"), "447700900123");
  assert.equal(whatsappUrl("abc", "hi"), null);
  const text = trackingMessage({ orderName: "#1001", courierName: "PostEx", trackingNumber: "CX-1", link: "https://app.example/track/abc" });
  const url = whatsappUrl("03001234567", text)!;
  assert.ok(url.startsWith("https://wa.me/923001234567?text="));
  assert.match(decodeURIComponent(url), /#1001[\s\S]*CX-1[\s\S]*https:\/\/app\.example\/track\/abc/);
});
