import assert from "node:assert/strict";
import test from "node:test";
import {
  BarcodeInputError, code128BValues, code128Bars, code128Patterns, code128Svg,
} from "../app/services/labels/code128";
import {
  LabelInputError, formatWeightKg, pageCss, parseLabelIds, validateLabelSettings, validateLogoUrl, defaultLabelSettings,
} from "../app/services/labels/label-settings";

const moduleString = (text: string) => {
  const { values } = code128BValues(text);
  return values.map((value) => [...code128Patterns[value]].map((width, index) => (index % 2 ? "0" : "1").repeat(Number(width))).join("")).join("");
};

test("Code 128 B checksums match hand-computed published examples", () => {
  // Wikipedia's PJJ123C example is checksum 54 with start A (103). Start B is 104, so the sum is one higher.
  assert.equal(code128BValues("PJJ123C").checksum, 55);
  assert.equal(code128BValues("A").checksum, (104 + 33) % 103);
  assert.equal(code128BValues("12345").checksum, 90);
  assert.deepEqual(code128BValues("A").values, [104, 33, 34, 106]);
});

test("Code 128 symbol table is well formed", () => {
  assert.equal(code128Patterns.length, 107);
  assert.equal(new Set(code128Patterns).size, 107);
  code128Patterns.slice(0, 106).forEach((pattern) => {
    assert.equal(pattern.length, 6);
    assert.equal([...pattern].reduce((sum, width) => sum + Number(width), 0), 11);
  });
  assert.equal([...code128Patterns[106]].reduce((sum, width) => sum + Number(width), 0), 13);
});

test("Code 128 modules use the standard start B and stop patterns", () => {
  const modules = moduleString("A");
  assert.ok(modules.startsWith("11010010000"));
  assert.ok(modules.endsWith("1100011101011"));
  assert.equal(modules.length, 11 * 4 + 2);
  assert.equal(code128Bars("A").modules, modules.length + 20);
});

test("Code 128 rejects text it cannot encode", () => {
  assert.throws(() => code128BValues(""), BarcodeInputError);
  assert.throws(() => code128BValues("café"), BarcodeInputError);
  assert.throws(() => code128BValues("a".repeat(49)), BarcodeInputError);
});

test("barcode SVG contains only safe markup", () => {
  const svg = code128Svg('<script>"&');
  assert.match(svg, /^<svg [^>]*><path [^>]*\/><\/svg>$/);
  assert.ok(!/script|onload|href|javascript|<img|<style/i.test(svg.replace("xmlns=\"http://www.w3.org/2000/svg\"", "")));
  const path = /d="([^"]*)"/.exec(svg)![1];
  assert.match(path, /^[Mhvz0-9 -]+$/);
});

test("logo addresses must be https", () => {
  assert.equal(validateLogoUrl(""), "");
  assert.equal(validateLogoUrl("https://cdn.example.com/logo.png"), "https://cdn.example.com/logo.png");
  for (const bad of ["http://cdn.example.com/a.png", "javascript:alert(1)", "data:image/png;base64,AA", "https://user:pw@cdn.example.com/a.png", "not a url", "https://localhost/a.png"]) {
    assert.throws(() => validateLogoUrl(bad), LabelInputError, bad);
  }
});

test("label settings validate format, footer length and logo", () => {
  assert.equal(validateLabelSettings(defaultLabelSettings).format, "A4_4UP");
  assert.throws(() => validateLabelSettings({ ...defaultLabelSettings, footerText: "x".repeat(141) }), LabelInputError);
  assert.throws(() => validateLabelSettings({ ...defaultLabelSettings, format: "A3" as never }), LabelInputError);
  assert.throws(() => validateLabelSettings({ ...defaultLabelSettings, showLogo: true, logoUrl: "" }), LabelInputError);
  assert.equal(validateLabelSettings({ ...defaultLabelSettings, footerText: "x".repeat(140) }).footerText.length, 140);
});

test("print route ids are bounded and de-duplicated", () => {
  assert.deepEqual(parseLabelIds("a1, b2,a1"), ["a1", "b2"]);
  assert.throws(() => parseLabelIds(""), LabelInputError);
  assert.throws(() => parseLabelIds(null), LabelInputError);
  assert.throws(() => parseLabelIds("a;b"), LabelInputError);
  assert.equal(parseLabelIds(Array.from({ length: 200 }, (_, i) => `id${i}`).join(",")).length, 200);
  assert.throws(() => parseLabelIds(Array.from({ length: 201 }, (_, i) => `id${i}`).join(",")), LabelInputError);
});

test("page rules and weight text", () => {
  assert.match(pageCss("THERMAL_4X6"), /4in 6in/);
  assert.match(pageCss("THERMAL_4X4"), /4in 4in/);
  assert.match(pageCss("A4_2UP"), /A4/);
  assert.equal(formatWeightKg(1500), "1.5 kg");
  assert.equal(formatWeightKg(0), "");
  assert.equal(formatWeightKg(null), "");
});

test("label COD line uses Rs with thousands separators for PKR and shows paisa only when non-zero", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { LabelView } = await import("../app/services/labels/label-view");
  const render = (codMinor: string, currency = "PKR") => renderToStaticMarkup(createElement(LabelView, {
    label: {
      shipmentId: "s1", courierName: "Test", trackingNumber: "CN123", orderName: "#1001", codMinor, currency, paid: false,
      pieces: 1, weightGrams: null, shipper: null, consignee: null, consigneeMissing: false, lines: [], note: "",
    },
    settings: defaultLabelSettings,
  }));
  assert.match(render("250000"), /COLLECT Rs 2,500</);
  assert.match(render("250050"), /COLLECT Rs 2,500\.50</);
  assert.match(render("12345678900"), /COLLECT Rs 123,456,789</);
  assert.doesNotMatch(render("250000"), /PKR/);
  assert.match(render("250000", "USD"), /COLLECT USD 2500\.00</);
});
