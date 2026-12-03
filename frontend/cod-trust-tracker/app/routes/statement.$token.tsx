import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData, useLocation } from "react-router";
import { resolvePublicLocale, storeLocaleFor, withLocaleCookie } from "../i18n/public.server";
import { StatementView } from "../components/statement-view";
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

export default function SharedStatement() {
  const { statement, locale } = useLoaderData<typeof loader>();
  const { search } = useLocation();
  return <StatementView statement={statement} locale={locale} search={search} />;
}
