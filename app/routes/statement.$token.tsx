import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData, useLocation } from "react-router";
import { resolvePublicLocale, storeLocaleFor, withLocaleCookie } from "../i18n/public.server";
import { LanguageSwitch, LocaleProvider, LocaleRoot, Ltr, useI18n } from "../i18n/react";
import { describeBalance, formatMinor } from "../services/ledger/ledger";
import { loadSharedStatement, statementPdfFor, validToken } from "../services/documents/statement-share.server";
import "../styles/i18n.css";
import { checkStatementRate } from "../services/http/statement-limit.server";

/** Hops of reverse proxy we run in front of the app. 0 (default) means X-Forwarded-For is not trusted. */
const trustedHops = () => Number.parseInt(process.env.OPERATIONS_TRUSTED_PROXY_HOPS ?? "0", 10) || 0;

const securityHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

export const headers: HeadersFunction = ({ loaderHeaders }) => ({ ...securityHeaders, ...Object.fromEntries(loaderHeaders.entries()) });

export async function loader({ request, params }: LoaderFunctionArgs) {
  const token = params.token ?? "";
  // A malformed token is the generic 404 with no database write; only well-formed tokens reach the limiter.
  if (!validToken(token)) {
    const { locale, setCookie } = resolvePublicLocale(request, "en");
    return data({ statement: null, locale }, { status: 404, headers: withLocaleCookie(securityHeaders, setCookie) });
  }
  // Bound guessing and PDF generation per client IP, plus a coarse per-token bucket.
  const decision = await checkStatementRate(request.headers, token, trustedHops());
  if (decision && !decision.allowed) throw new Response("Too many requests. Try again later.", { status: 429, headers: { ...securityHeaders, "Retry-After": String(decision.retryAfterSeconds) } });
  const wantsPdf = new URL(request.url).searchParams.get("format") === "pdf";
  const statement = await loadSharedStatement(token, new Date(), !wantsPdf);
  // An invalid link falls back to English; the answer never depends on whether a token exists.
  const { locale, setCookie } = resolvePublicLocale(request, statement ? await storeLocaleFor(statement.shop) : "en");
  const pageHeaders = withLocaleCookie(securityHeaders, setCookie);
  if (!statement) return data({ statement: null, locale }, { status: 404, headers: pageHeaders });
  if (wantsPdf) {
    const bytes = await statementPdfFor({ ...statement, rows: statement.rows });
    return new Response(new Uint8Array(bytes), { headers: {
      ...securityHeaders, "Content-Type": "application/pdf", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename="statement-${statement.from}-to-${statement.to}.pdf"`,
    } });
  }
  const balance = (net: bigint) => { const { side, amountMinor } = describeBalance(net); return { side, amount: formatMinor(amountMinor) }; };
  return data({
    statement: {
      merchant: statement.merchant, partyName: statement.partyName, from: statement.from, to: statement.to,
      expiresAt: statement.expiresAt.toISOString().slice(0, 10),
      opening: balance(statement.openingMinor), closing: balance(statement.closingMinor),
      rows: statement.rows.map((row) => ({
        date: row.date, details: row.details, gave: row.direction === "GAVE" ? formatMinor(row.amountMinor) : "",
        got: row.direction === "GOT" ? formatMinor(row.amountMinor) : "", balance: formatMinor(row.runningMinor),
      })),
    },
    locale,
  }, { headers: pageHeaders });
}

const css = `
.shared-statement { font-family: system-ui, sans-serif; max-width: 820px; margin: 0 auto; padding: 16px; color: #111; font-size: 16px; }
.shared-statement table { width: 100%; border-collapse: collapse; margin-top: 12px; }
.shared-statement th, .shared-statement td { border-bottom: 1px solid #ccc; padding: 6px 8px; text-align: start; font-size: 14px; }
.shared-statement .num { text-align: end; font-variant-numeric: tabular-nums; }
.shared-statement .table-wrap { overflow-x: auto; }
`;

type Balance = { side: "GET" | "GIVE" | "SETTLED"; amount: string };

export default function SharedStatement() {
  const { statement, locale } = useLoaderData<typeof loader>();
  return <LocaleProvider locale={locale}><LocaleRoot locale={locale}><StatementBody statement={statement} /></LocaleRoot></LocaleProvider>;
}

function StatementBody({ statement }: { statement: ReturnType<typeof useLoaderData<typeof loader>>["statement"] }) {
  const { t, locale } = useI18n();
  const { search } = useLocation();
  const switcher = <LanguageSwitch locale={locale} search={search} />;
  const balanceText = (balance: Balance) => balance.side === "SETTLED"
    ? t("pub.balanceSettled")
    : <>{t(balance.side === "GET" ? "pub.balanceGet" : "pub.balanceGive")} <Ltr>Rs {balance.amount}</Ltr></>;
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
            <tr key={`${row.date}-${index}`}><td><Ltr>{row.date}</Ltr></td><td>{row.details}</td><td className="num"><Ltr>{row.gave}</Ltr></td><td className="num"><Ltr>{row.got}</Ltr></td><td className="num"><Ltr>{row.balance}</Ltr></td></tr>
          ))}
        </tbody>
      </table></div>
    </main>
  );
}
