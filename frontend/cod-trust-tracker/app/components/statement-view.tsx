import type { Locale } from "../i18n/locale";
import { LanguageSwitch, LocaleProvider, LocaleRoot, Ltr, useI18n } from "../i18n/react";

const css = `
.shared-statement { font-family: system-ui, sans-serif; max-width: 820px; margin: 0 auto; padding: 16px; color: #111; font-size: 16px; }
.shared-statement table { width: 100%; border-collapse: collapse; margin-top: 12px; }
.shared-statement th, .shared-statement td { border-bottom: 1px solid #ccc; padding: 6px 8px; text-align: start; font-size: 14px; }
.shared-statement .num { text-align: end; font-variant-numeric: tabular-nums; }
.shared-statement .table-wrap { overflow-x: auto; }
@media (max-width: 480px) { .shared-statement { padding: 12px; } .shared-statement th, .shared-statement td { padding: 6px 4px; font-size: 13px; } }
`;

type Balance = { side: "GET" | "GIVE" | "SETTLED"; amount: string };
export type StatementData = {
  merchant: string; partyName: string; from: string; to: string; expiresAt: string; opening: Balance; closing: Balance;
  rows: Array<{ date: string; details: string; gave: string; got: string; balance: string }>;
};

export function StatementView(props: { statement: StatementData | null; locale: Locale; search: string }) {
  return <LocaleProvider locale={props.locale}><LocaleRoot locale={props.locale}><StatementBody {...props} /></LocaleRoot></LocaleProvider>;
}

function StatementBody({ statement, locale, search }: { statement: StatementData | null; locale: Locale; search: string }) {
  const { t } = useI18n();
  const switcher = <LanguageSwitch locale={locale} search={search} />;
  const balanceText = (balance: Balance) => balance.side === "SETTLED"
    ? t("pub.balanceSettled")
    : <>{t(balance.side === "GET" ? "pub.balanceGet" : "pub.balanceGive")} <Ltr nowrap>Rs {balance.amount}</Ltr></>;
  if (!statement) {
    return <main className="shared-statement"><style>{css}</style>{switcher}<h1>{t("pub.statementUnavailable")}</h1><p>{t("pub.statementUnavailableHelp")}</p></main>;
  }
  return (
    <main className="shared-statement">
      <style>{css}</style>
      {switcher}
      <h1>{t("pub.statementTitle")}</h1>
      <p><strong>{statement.merchant}</strong> · <strong>{statement.partyName}</strong></p>
      <p>{t("pub.statementPeriod", { from: statement.from, to: statement.to, expires: statement.expiresAt })}</p>
      <p>{t("pub.statementOpening")}: <strong>{balanceText(statement.opening)}</strong>. {t("pub.statementClosing")}: <strong>{balanceText(statement.closing)}</strong>.</p>
      <p><a href="?format=pdf">{t("pub.statementPdf")}</a></p>
      <div className="table-wrap"><table>
        <thead><tr><th>{t("common.date")}</th><th>{t("common.note")}</th><th className="num">{t("pub.statementGave")}</th><th className="num">{t("pub.statementGot")}</th><th className="num">{t("pub.statementBalance")}</th></tr></thead>
        <tbody>
          {statement.rows.length === 0 ? <tr><td colSpan={5}>{t("pub.statementNoEntries")}</td></tr> : null}
          {statement.rows.map((row, index) => (
            <tr key={`${row.date}-${index}`}><td><Ltr nowrap>{row.date}</Ltr></td><td>{row.details}</td><td className="num"><Ltr nowrap>{row.gave}</Ltr></td><td className="num"><Ltr nowrap>{row.got}</Ltr></td><td className="num"><Ltr nowrap>{row.balance}</Ltr></td></tr>
          ))}
        </tbody>
      </table></div>
    </main>
  );
}
