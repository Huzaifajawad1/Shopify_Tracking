// Locale model, translation helper and display formatting. Pure: no React, no server imports.
//
// Number policy: amounts, counts, phone numbers and tracking codes always use Western digits (0-9), in every
// locale, so merchants and riders can copy them into a courier portal, WhatsApp or a bank app. Money is kept as
// BigInt minor units (paisa) until the moment it is rendered by `formatPkr`.
export const locales = ["en", "ur", "roman"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "en";

export const localeMeta: Record<Locale, { label: string; dir: "ltr" | "rtl"; lang: string; intl: string }> = {
  en: { label: "English", dir: "ltr", lang: "en", intl: "en-PK" },
  ur: { label: "اردو", dir: "rtl", lang: "ur", intl: "ur-PK-u-nu-latn" },
  // Roman Urdu is Urdu written in Latin letters: left to right, tagged as Latin-script Urdu.
  roman: { label: "Roman Urdu", dir: "ltr", lang: "ur-Latn", intl: "en-PK" },
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value);
}

/** Parse untrusted input (form field, query string, cookie, DB value). Unknown values give the fallback. */
export function parseLocale(value: unknown, fallback: Locale = defaultLocale): Locale {
  return isLocale(value) ? value : fallback;
}

export function localeAttrs(locale: Locale): { dir: "ltr" | "rtl"; lang: string } {
  return { dir: localeMeta[locale].dir, lang: localeMeta[locale].lang };
}

export type MessageVars = Record<string, string | number | bigint | null | undefined>;
export type Catalogue = Readonly<Record<string, string>>;

export function interpolate(template: string, vars?: MessageVars) {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined || value === null ? match : String(value);
  });
}

/** Look a key up in a locale's catalogue, falling back to English, then to the key itself. */
export function translate(
  catalogues: Record<Locale, Catalogue>, locale: Locale, key: string, vars?: MessageVars,
) {
  const template = catalogues[locale][key] ?? catalogues.en[key] ?? key;
  return interpolate(template, vars);
}

/** Placeholder names used by a template, for the completeness test. */
export function placeholders(template: string) {
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Integer with thousands separators, Western digits. */
export function formatInteger(value: number | bigint) {
  const big = typeof value === "bigint" ? value : BigInt(Math.trunc(value));
  return `${big < 0n ? "-" : ""}${group((big < 0n ? -big : big).toString())}`;
}

/** Decimal PKR amount from integer minor units (paisa). Never converts through floating point. */
export function formatPkr(minor: bigint, options: { symbol?: boolean } = {}) {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const paisa = abs % 100n;
  const amount = `${group((abs / 100n).toString())}${paisa === 0n ? "" : `.${paisa.toString().padStart(2, "0")}`}`;
  const body = options.symbol === false ? amount : `PKR ${amount}`;
  // The minus sign is kept ahead of the digits and forced left-to-right so RTL text cannot reorder it.
  return negative ? `-${body}` : body;
}

export function formatDate(value: Date | string, locale: Locale, options: Intl.DateTimeFormatOptions = {}) {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(localeMeta[locale].intl, {
    timeZone: "Asia/Karachi", dateStyle: "medium", ...options,
  }).format(date);
}

export function formatDateTime(value: Date | string, locale: Locale) {
  return formatDate(value, locale, { dateStyle: "medium", timeStyle: "short" });
}
