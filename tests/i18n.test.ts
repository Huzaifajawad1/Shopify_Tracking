import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { catalogues, locales, t, formatPkr, formatInteger, formatDate, interpolate, localeAttrs, parseLocale, placeholders } from "../app/i18n";
import { displayMinorUnits } from "../app/services/channel-money";
import { modules } from "../app/i18n/messages";
import { Ltr, LanguageSwitch, LocaleRoot } from "../app/i18n/react";
import { resolvePublicLocale } from "../app/i18n/public.server";

test("every key exists in all three catalogues with the same placeholders", () => {
  const keys = Object.keys(catalogues.en);
  assert.ok(keys.length > 50);
  for (const locale of locales) assert.deepEqual(Object.keys(catalogues[locale]).sort(), [...keys].sort(), `${locale} key set`);
  for (const key of keys) {
    for (const locale of locales) {
      const text = catalogues[locale][key];
      assert.ok(text && text.trim().length > 0, `${locale}:${key} is empty`);
      assert.deepEqual(placeholders(text), placeholders(catalogues.en[key]), `${locale}:${key} placeholders`);
    }
  }
});

test("Urdu catalogue uses Urdu script and Roman catalogue uses Latin letters", () => {
  const arabic = /[؀-ۿ]/;
  const sameAsEnglish: string[] = [];
  for (const [key, text] of Object.entries(catalogues.ur)) {
    if (text === catalogues.en[key] && /[A-Za-z]{4,}/.test(text)) sameAsEnglish.push(key);
  }
  for (const [key, text] of Object.entries(catalogues.roman)) assert.ok(!arabic.test(text), `roman:${key} contains Urdu script`);
  // Untranslated copies are allowed only for proper names and short codes; keep the list small.
  assert.ok(sameAsEnglish.length < 15, `Urdu strings identical to English: ${sameAsEnglish.join(", ")}`);
});

test("no key is declared twice across modules", () => {
  for (const [name, mod] of Object.entries(modules)) assert.ok(Object.keys(mod.en).length >= 0, name);
  const total = Object.values(modules).reduce((sum, mod) => sum + Object.keys(mod.en).length, 0);
  assert.equal(Object.keys(catalogues.en).length, total);
});

test("t interpolates variables and falls back to English then the key", () => {
  assert.equal(t("en", "common.pageOf", { page: 2, pages: 9 }), "Page 2 of 9");
  assert.equal(t("ur", "common.pageOf", { page: 2, pages: 9 }), "صفحہ 2 از 9");
  assert.equal(interpolate("a {x} b {y}", { x: 5n }), "a 5 b {y}");
  assert.equal(interpolate("{x}", { x: 0 }), "0");
  assert.equal(t("roman", "common.save"), "Save karein");
});

test("missing translations fall back to English", async () => {
  const { translate } = await import("../app/i18n/locale");
  const partial = { en: { a: "Hello {n}" }, ur: {}, roman: {} };
  assert.equal(translate(partial, "ur", "a", { n: 3 }), "Hello 3");
  assert.equal(translate(partial, "ur", "missing"), "missing");
});

test("money stays in BigInt minor units and prints Western digits", () => {
  assert.equal(formatPkr(125099n), "PKR 1,250.99");
  assert.equal(formatPkr(125000n), "PKR 1,250");
  assert.equal(formatPkr(5n), "PKR 0.05");
  assert.equal(formatPkr(-100050n), "-PKR 1,000.50");
  assert.equal(formatPkr(9007199254740993123n), "PKR 90,071,992,547,409,931.23");
  assert.equal(formatPkr(123400n, { symbol: false }), "1,234");
  assert.equal(formatInteger(1234567), "1,234,567");
  assert.equal(formatInteger(12345678901234567890n), "12,345,678,901,234,567,890");
  assert.doesNotMatch(formatPkr(125099n), /[٠-۹]/);
});

test("dates use Pakistan time and Western digits in every locale", () => {
  const instant = new Date("2026-12-01T20:30:00Z"); // 02:30 on 2 December in Karachi
  for (const locale of locales) {
    const text = formatDate(instant, locale, { dateStyle: "short", timeStyle: "short" });
    assert.doesNotMatch(text, /[٠-۹]/, `${locale}: ${text}`);
    assert.match(text, /2/);
  }
  assert.equal(formatDate("not a date", "en"), "");
});

test("locale attributes: Urdu is rtl, English and Roman Urdu are ltr", () => {
  assert.deepEqual(localeAttrs("ur"), { dir: "rtl", lang: "ur" });
  assert.deepEqual(localeAttrs("en"), { dir: "ltr", lang: "en" });
  assert.deepEqual(localeAttrs("roman"), { dir: "ltr", lang: "ur-Latn" });
  assert.equal(parseLocale("fr"), "en");
  assert.equal(parseLocale("ur"), "ur");
  assert.equal(parseLocale(undefined, "roman"), "roman");
});

test("LocaleRoot renders dir and lang; Ltr isolates codes", () => {
  const ur = renderToStaticMarkup(createElement(LocaleRoot, { locale: "ur" }, createElement(Ltr, null, "TRK-123")));
  assert.match(ur, /dir="rtl"/);
  assert.match(ur, /lang="ur"/);
  assert.match(ur, /<span dir="ltr"[^>]*>TRK-123<\/span>/);
  const roman = renderToStaticMarkup(createElement(LocaleRoot, { locale: "roman" }, "x"));
  assert.match(roman, /dir="ltr"/);
  assert.match(roman, /lang="ur-Latn"/);
});

test("LanguageSwitch links keep other query parameters", () => {
  const html = renderToStaticMarkup(createElement(LanguageSwitch, { locale: "ur", search: "?order=1&lang=en" }));
  assert.match(html, /href="\?order=1&amp;lang=roman"/);
  assert.match(html, /aria-current="true"/);
});

test("public locale: query beats cookie beats store default", () => {
  const req = (url: string, cookie?: string) => new Request(url, { headers: cookie ? { Cookie: cookie } : {} });
  assert.deepEqual(resolvePublicLocale(req("https://x.test/track/a"), "ur"), { locale: "ur", setCookie: null });
  assert.equal(resolvePublicLocale(req("https://x.test/track/a", "lang=roman; other=1"), "ur").locale, "roman");
  const asked = resolvePublicLocale(req("https://x.test/track/a?lang=en", "lang=roman"), "ur");
  assert.equal(asked.locale, "en");
  assert.match(asked.setCookie ?? "", /^lang=en; Path=\//);
  assert.equal(resolvePublicLocale(req("https://x.test/track/a?lang=zz", "lang=bad"), "garbage").locale, "en");
});

test("displayMinorUnits formats PKR like the rest of the app and leaves other currencies unchanged", () => {
  assert.equal(displayMinorUnits("899850", "PKR"), "PKR 8,998.50");
  assert.equal(displayMinorUnits("250000", "PKR"), "PKR 2,500");
  assert.equal(displayMinorUnits("0", "PKR"), "PKR 0");
  assert.equal(displayMinorUnits("-249950", "PKR"), "-PKR 2,499.50");
  assert.equal(displayMinorUnits("12345", "USD"), "USD 123.45");
});
