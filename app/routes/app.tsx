import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { isRouteErrorResponse, Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { AppProvider as PolarisAppProvider } from "@shopify/polaris";
import enTranslations from "@shopify/polaris/locales/en.json";
import "@shopify/polaris/build/esm/styles.css";
import "../styles/i18n.css";

import { LanguageToggle } from "../components/language-toggle";
import { translator } from "../i18n";
import { LocaleProvider, LocaleRoot } from "../i18n/react";
import { readStaffLocale } from "../i18n/user-locale.server";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { role, actorId, session } = await requireStore(request);
  const { locale, storeLocale } = await readStaffLocale(session.shop, actorId);

  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "", role, locale, storeLocale };
};

export default function App() {
  const { apiKey, role, locale, storeLocale } = useLoaderData<typeof loader>();
  const t = translator(locale);

  return (
    <AppProvider embedded apiKey={apiKey}>
      <PolarisAppProvider i18n={enTranslations}>
        <s-app-nav>
          <s-link href="/app">{t("common.nav.overview")}</s-link>
          <s-link href="/app/setup-guide">{t("common.nav.setupGuide")}</s-link>
          <s-link href="/app/orders">{t("common.nav.orders")}</s-link>
          {hasStorePermission(role, "operations") ? <s-link href="/app/channels">{t("common.nav.channels")}</s-link> : null}
          <s-link href="/app/inventory">{t("common.nav.inventory")}</s-link>
          {hasStorePermission(role, "warehouse") ? <s-link href="/app/purchasing">{t("common.nav.purchasing")}</s-link> : null}
          {hasStorePermission(role, "operations") ? <s-link href="/app/order-risk">{t("common.nav.orderRisk")}</s-link> : null}
          <s-link href="/app/shipments">{t("common.nav.shipments")}</s-link>
          {hasStorePermission(role, "owner") ? <s-link href="/app/tracking-sync">{t("common.nav.trackingSync")}</s-link> : null}
          {hasStorePermission(role, "owner") ? <s-link href="/app/fulfilment">{t("common.nav.fulfilment")}</s-link> : null}
          {hasStorePermission(role, "warehouse") ? <s-link href="/app/dispatch">{t("common.nav.dispatch")}</s-link> : null}
          {hasStorePermission(role, "operations") ? <s-link href="/app/riders">{t("common.nav.riders")}</s-link> : null}
          <s-link href="/app/returns">{t("common.nav.returns")}</s-link>
          {hasStorePermission(role, "support") ? <s-link href="/app/support">{t("common.nav.support")}</s-link> : null}
          {hasStorePermission(role, "finance") ? <s-link href="/app/finance">{t("common.nav.finance")}</s-link> : null}
          {hasStorePermission(role, "finance") ? <s-link href="/app/courier-invoices">{t("common.nav.courierInvoices")}</s-link> : null}
          {hasStorePermission(role, "finance") ? <s-link href="/app/khata">{t("common.nav.khata")}</s-link> : null}
          {hasStorePermission(role, "finance") ? <s-link href="/app/invoices">{t("common.nav.invoices")}</s-link> : null}
          {hasStorePermission(role, "finance") ? <s-link href="/app/expenses">{t("common.nav.expenses")}</s-link> : null}
          {hasStorePermission(role, "operations") ? <s-link href="/app/marketing">{t("common.nav.marketing")}</s-link> : null}
          <s-link href="/app/reports">{t("common.nav.reports")}</s-link>
          <s-link href="/app/courier-analytics">{t("common.nav.courierAnalytics")}</s-link>
          <s-link href="/app/workspaces">{t("common.nav.stores")}</s-link>
          {hasStorePermission(role, "owner") ? <s-link href="/app/settings">{t("common.nav.settings")}</s-link> : null}
        </s-app-nav>
        <LocaleProvider locale={locale}>
          <LanguageToggle locale={locale} storeLocale={storeLocale} />
          <LocaleRoot locale={locale}><Outlet /></LocaleRoot>
        </LocaleProvider>
      </PolarisAppProvider>
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 403) {
    return <main style={{ padding: 24 }}><h1>Store access required</h1><p>{typeof error.data === "string" ? error.data : "Ask the store owner to grant access."}</p></main>;
  }
  return boundary.error(error);
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
