import { createContext, useContext, useMemo, type ReactNode } from "react";
import { formatDate, formatDateTime, formatInteger, formatPkr, localeAttrs, localeMeta, type Locale } from "./locale";
import { translator, type Translate } from "./index";

export type I18n = {
  locale: Locale; dir: "ltr" | "rtl"; lang: string; t: Translate;
  money: (minor: bigint | string | number) => string;
  integer: (value: number | bigint) => string;
  date: (value: Date | string) => string;
  dateTime: (value: Date | string) => string;
};

export function createI18n(locale: Locale): I18n {
  const attrs = localeAttrs(locale);
  return {
    locale, ...attrs, t: translator(locale),
    money: (minor) => formatPkr(typeof minor === "bigint" ? minor : BigInt(minor)),
    integer: formatInteger,
    date: (value) => formatDate(value, locale),
    dateTime: (value) => formatDateTime(value, locale),
  };
}

const I18nContext = createContext<I18n>(createI18n("en"));

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const value = useMemo(() => createI18n(locale), [locale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export const useI18n = () => useContext(I18nContext);

/**
 * Wrapper that sets `lang` and `dir`. Urdu is right-to-left, English and Roman Urdu are left-to-right.
 * The `i18n-root` class lets `i18n.css` mirror Polaris layouts that use physical properties.
 */
export function LocaleRoot({ locale, children, className }: { locale: Locale; children?: ReactNode; className?: string }) {
  const { dir, lang } = localeAttrs(locale);
  return <div dir={dir} lang={lang} data-locale={locale} className={["i18n-root", className].filter(Boolean).join(" ")}>{children}</div>;
}

/** Numbers, amounts, phone numbers and tracking codes: always left-to-right so they stay copyable. */
export function Ltr({ children, nowrap }: { children?: ReactNode; nowrap?: boolean }) {
  return <span dir="ltr" style={nowrap ? { unicodeBidi: "isolate", whiteSpace: "nowrap" } : { unicodeBidi: "isolate" }}>{children}</span>;
}

/** Plain-link language switch for public pages. Works without JavaScript; the loader stores the choice in a cookie. */
export function LanguageSwitch({ locale, search }: { locale: Locale; search?: string }) {
  const { t } = createI18n(locale);
  return (
    <nav aria-label={t("common.language")} className="i18n-switch" dir="ltr">
      {(Object.keys(localeMeta) as Locale[]).map((code) => {
        const params = new URLSearchParams(search ?? "");
        params.set("lang", code);
        return (
          <a key={code} href={`?${params.toString()}`} lang={localeMeta[code].lang} aria-current={code === locale ? "true" : undefined}
            style={{ padding: "6px 12px", border: "1px solid #888", borderRadius: 6, marginInlineEnd: 6, textDecoration: "none",
              fontWeight: code === locale ? 700 : 400, background: code === locale ? "rgba(128,128,128,0.3)" : "transparent", color: "inherit" }}>
            {localeMeta[code].label}
          </a>
        );
      })}
    </nav>
  );
}
