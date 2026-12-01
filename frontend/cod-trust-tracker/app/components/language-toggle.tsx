import { useFetcher } from "react-router";
import { locales, localeMeta, type Locale } from "../i18n/locale";
import { translator } from "../i18n";

/** Quick language switch in the app frame. Saves the choice for this staff user only; the owner sets the store default in Settings. */
export function LanguageToggle({ locale, storeLocale }: { locale: Locale; storeLocale: Locale }) {
  const fetcher = useFetcher();
  const pending = fetcher.formData?.get("locale");
  const shown = typeof pending === "string" && (locales as readonly string[]).includes(pending) ? (pending as Locale) : locale;
  const t = translator(shown);
  return (
    <div dir="ltr" role="group" aria-label={t("common.language")}
      style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end", padding: "8px 16px", flexWrap: "wrap" }}>
      <span style={{ fontSize: 13 }}>{t("common.language")}:</span>
      <fetcher.Form method="post" action="/app/locale">
        <input type="hidden" name="locale" value="default" />
        <button type="submit" lang={localeMeta[storeLocale].lang} title={localeMeta[storeLocale].label}
          style={{ padding: "4px 10px", border: "1px solid #8a8a8a", borderRadius: 6, cursor: "pointer", background: "#fff", color: "#303030" }}>
          {t("common.languageStore")}
        </button>
      </fetcher.Form>
      {locales.map((code) => (
        <fetcher.Form method="post" action="/app/locale" key={code}>
          <input type="hidden" name="locale" value={code} />
          <button type="submit" lang={localeMeta[code].lang} aria-pressed={shown === code} title={code === storeLocale ? t("common.languageStore") : undefined}
            style={{ padding: "4px 10px", border: "1px solid #8a8a8a", borderRadius: 6, cursor: "pointer",
              fontWeight: shown === code ? 700 : 400, background: shown === code ? "#e3e3e3" : "#fff", color: "#303030" }}>
            {localeMeta[code].label}
          </button>
        </fetcher.Form>
      ))}
    </div>
  );
}
