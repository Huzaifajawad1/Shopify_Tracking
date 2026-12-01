import { Badge, Banner, BlockStack, Button, Card, DataTable, InlineStack, Page, Text } from "@shopify/polaris";
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { isLocale, localeMeta, locales, t as translateFor } from "../i18n";
import { useI18n } from "../i18n/react";
import { PrivateDownload } from "../components/private-download";
import { adminGraphql } from "../services/channel-graphql.server";
import { shopifyReturnsScope } from "../services/logistics/shopify-returns.server";
import { requireStore } from "../services/store-access.server";
import { assignableRoles, isAssignableRole } from "../services/store-roles";
import { shopifyPricingUrl } from "../services/shopify-pricing";
import { listWorkspaceLinks } from "../services/workspace-switch.server";

type AppSubscription = { name: string; status: string; test: boolean };
type ShopifySetup = {
  shop: { currencyCode: string; billingAddress: { countryCodeV2: string | null } | null };
  currentAppInstallation: { activeSubscriptions: AppSubscription[]; accessScopes: { handle: string }[] };
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, actorId, admin } = await requireStore(request, "owner");
  const [workspace, members, requests, failed, commerce, couriers, whatsapp, remittance, bankCredit, allocation, links, shopifySetup] = await Promise.all([
    db.storeWorkspace.findUniqueOrThrow({ where: { shop }, select: { displayName: true, locale: true } }),
    db.storeMember.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 100, select: { userId: true, displayName: true, role: true } }),
    db.dataAccessRequest.findMany({
      where: { shop },
      orderBy: { createdAt: "desc" },
      take: 25,
      select: { requestId: true, status: true, createdAt: true },
    }),
    db.shopifyJob.count({ where: { shop, status: "FAILED" } }),
    db.commerceSettings.findUnique({ where: { shop }, select: { lastSyncedAt: true } }),
    db.courierAccount.groupBy({ by: ["connectionStatus"], where: { shop, status: "ACTIVE" }, _count: { _all: true } }),
    db.whatsAppConnection.findUnique({
      where: { shop }, select: { phoneNumberId: true, templateName: true, language: true, updatedAt: true },
    }),
    db.financeRemittanceImport.findFirst({ where: { shop }, select: { id: true } }),
    db.financeBankImport.findFirst({ where: { shop }, select: { id: true } }),
    db.financeAllocation.findFirst({ where: { shop, reversedAt: null }, select: { id: true } }),
    listWorkspaceLinks({ shop, actorId }),
    adminGraphql<ShopifySetup>(admin, `#graphql
      query OperationsSetup {
        shop { currencyCode billingAddress { countryCodeV2 } }
        currentAppInstallation {
          activeSubscriptions { name status test }
          accessScopes { handle }
        }
      }
    `).catch((error: unknown) => {
      if (error instanceof Response) throw error;
      return null;
    }),
  ]);
  const verifiedWhatsAppReply = whatsapp && await db.whatsAppDispatch.findFirst({
    where: {
      shop,
      senderPhoneId: whatsapp.phoneNumberId,
      templateName: whatsapp.templateName,
      language: whatsapp.language,
      createdAt: { gte: whatsapp.updatedAt },
      deliveryStatus: { in: ["delivered", "read"] },
      replies: { some: {} },
    },
    select: { id: true },
  });
  // eslint-disable-next-line no-undef
  const pricingUrl = shopifyPricingUrl(shop, process.env.SHOPIFY_APP_HANDLE);
  return {
    workspace, members, requests, failed, pricingUrl,
    subscriptions: shopifySetup?.currentAppInstallation?.activeSubscriptions ?? null,
    connections: {
      country: shopifySetup?.shop.billingAddress?.countryCodeV2 ?? null,
      currency: shopifySetup?.shop.currencyCode ?? null,
      returnDetailsAccess: shopifySetup?.currentAppInstallation?.accessScopes
        ?.some(({ handle }) => handle === shopifyReturnsScope) ?? null,
      linkedStoreCount: new Set(links.map((link) => link.shop)).size,
      lastOrderSync: commerce?.lastSyncedAt?.toISOString() ?? null,
      courierCounts: Object.fromEntries(couriers.map(({ connectionStatus, _count }) => [connectionStatus, _count._all])),
      whatsappConfigured: Boolean(whatsapp),
      whatsappDeliveryAndReply: Boolean(verifiedWhatsAppReply),
      hasRemittanceImport: Boolean(remittance),
      hasBankImport: Boolean(bankCredit),
      hasBankAllocation: Boolean(allocation),
    },
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session: { shop } } = await requireStore(request, "owner");
  const fields = await request.formData();
  const intent = fields.get("intent");

  if (intent === "workspace") {
    const name = fields.get("displayName");
    const locale = fields.get("locale");
    if (typeof name !== "string" || name.trim().length > 80 || !isLocale(locale)) {
      return data({ error: translateFor("en", "settings.invalid") }, { status: 400 });
    }
    await db.storeWorkspace.update({ where: { shop }, data: { displayName: name.trim() || null, locale } });
    return { message: translateFor("en", "settings.updated") };
  }

  if (intent === "member") {
    const userId = fields.get("userId");
    const role = fields.get("role");
    if (typeof userId !== "string" || !/^\d{1,22}$/.test(userId) || !isAssignableRole(role)) {
      return data({ error: "Choose a store team member and role." }, { status: 400 });
    }
    const updated = await db.storeMember.updateMany({ where: { shop, userId }, data: { role } });
    return updated.count ? { message: "Store role updated." } : data({ error: "Team member not found." }, { status: 404 });
  }

  if (intent === "retry") {
    const retried = await db.shopifyJob.updateMany({
      where: { shop, status: "FAILED" },
      data: { status: "PENDING", attempts: 0, runAfter: new Date(), lockedUntil: null, lockId: null, lastError: null },
    });
    return { message: `${retried.count} sync job(s) queued for retry.` };
  }

  if (intent === "privacy") {
    const requestId = fields.get("requestId");
    if (typeof requestId !== "string" || !/^\d{1,22}$/.test(requestId)) {
      return data({ error: "Choose a privacy request." }, { status: 400 });
    }
    const updated = await db.dataAccessRequest.updateMany({
      where: { shop, requestId, status: "PENDING" },
      data: { status: "FULFILLED", fulfilledAt: new Date() },
    });
    return updated.count ? { message: "Request marked fulfilled." } : data({ error: "Open request not found." }, { status: 404 });
  }

  return data({ error: "Unknown setting action." }, { status: 400 });
}

const roles: Record<(typeof assignableRoles)[number], string> = {
  OPERATIONS: "Operations", WAREHOUSE: "Warehouse", SUPPORT: "Customer support",
  FINANCE: "Finance", VIEWER: "Read-only", PENDING: "No access",
};

function ConnectionStatus({ connections, failed }: {
  connections: Awaited<ReturnType<typeof loader>>["connections"];
  failed: number;
}) {
  const {
    country, currency, returnDetailsAccess, linkedStoreCount, lastOrderSync, courierCounts,
    whatsappConfigured, whatsappDeliveryAndReply, hasRemittanceImport, hasBankImport, hasBankAllocation,
  } = connections;
  const market = [country, currency].filter(Boolean).join(" · ") || "Unavailable";
  const verified = courierCounts.VERIFIED ?? 0;
  const manual = courierCounts.MANUAL ?? 0;
  const unchecked = courierCounts.CONFIGURED ?? 0;
  const errors = courierCounts.ERROR ?? 0;
  const courierStatus = [
    ...(verified ? [`${verified} API checked`] : []),
    ...(manual ? [`${manual} portal and CSV`] : []),
    ...(unchecked ? [`${unchecked} awaiting check`] : []),
    ...(errors ? [`${errors} need attention`] : []),
  ];
  const lastSyncLabel = lastOrderSync ? new Intl.DateTimeFormat("en-PK", {
    timeZone: "Asia/Karachi", dateStyle: "medium", timeStyle: "short",
  }).format(new Date(lastOrderSync)) : null;
  return (
    <Card>
      <BlockStack gap="300">
        <Text as="h2" variant="headingMd">Integration status</Text>
        <DataTable
          columnContentTypes={["text", "text", "text"]}
          headings={["Integration", "Status", "Evidence and setup"]}
          rows={[
            [
              "Shopify store country and currency",
              <Badge key="market" tone={country === "PK" && currency === "PKR" ? "success" : undefined}>{market}</Badge>,
              "Pakistan pilot payments use a Pakistan store and PKR.",
            ],
            [
              "Shopify orders",
              <Badge key="orders" tone={failed ? "warning" : lastSyncLabel ? "success" : "attention"}>
                {failed ? `${failed} failed sync jobs` : lastSyncLabel ? "Order sync verified" : "First sync pending"}
              </Badge>,
              <BlockStack key="orders-next" gap="100">
                {lastSyncLabel && <Text as="span">Last completed sync {lastSyncLabel}</Text>}
                <Link to="/app/orders">Open orders</Link>
              </BlockStack>,
            ],
            [
              "Courier accounts",
              courierStatus.join(" · ") || "Setup needed",
              <BlockStack key="courier-next" gap="100">
                <Text as="span">Book shipments in the courier portal and import the waybills.</Text>
                <Link to="/app/couriers">Connect or check an account</Link>
              </BlockStack>,
            ],
            [
              "WhatsApp confirmations",
              whatsappDeliveryAndReply ? "Delivery and reply recorded" : whatsappConfigured ? "Sender configured" : "Setup needed",
              <BlockStack key="whatsapp-next" gap="100">
                {whatsappConfigured && !whatsappDeliveryAndReply && <Text as="span">Verify with an opted-in test recipient.</Text>}
                <Link to="/app/support">Open WhatsApp setup</Link>
              </BlockStack>,
            ],
            [
              "Courier settlements and bank credits",
              hasBankAllocation ? "Bank allocation recorded" : hasRemittanceImport && hasBankImport ? "Files imported" : "Files needed",
              <BlockStack key="finance-next" gap="100">
                <Text as="span">{hasBankAllocation ? "An active payout allocation exists." : "Import a courier statement and its matching bank credit."}</Text>
                <Link to="/app/finance">Open reconciliation</Link>
              </BlockStack>,
            ],
            [
              "Prepaid payments",
              "Shopify transaction view",
              <BlockStack key="prepaid-next" gap="100">
                <Text as="span">Configure the payment provider in Shopify. Direct settlement feeds are pending.</Text>
                <Link to="/app/payments">Open payment setup</Link>
              </BlockStack>,
            ],
            [
              "Shopify returns",
              returnDetailsAccess === null ? "Access unavailable" : returnDetailsAccess ? "Return details granted" : "Return details access needed",
              <Link key="returns-next" to="/app/returns/shopify">Open Shopify returns setup</Link>,
            ],
            [
              "Linked stores",
              linkedStoreCount ? String(linkedStoreCount) : "None linked",
              <Link key="stores-next" to="/app/workspaces">Open stores</Link>,
            ],
          ]}
        />
      </BlockStack>
    </Card>
  );
}

export default function WorkspaceSettings() {
  const { workspace, members, requests, failed, subscriptions, pricingUrl, connections } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  const { t } = useI18n();
  return (
    <Page title={t("settings.title")}>
      <BlockStack gap="400">
        {result && "error" in result ? <Banner tone="critical">{result.error}</Banner> : null}
        {result && "message" in result ? <Banner tone="success">{result.message}</Banner> : null}
        <ConnectionStatus connections={connections} failed={failed} />
        <Card>
          <Form method="post">
            <input name="intent" value="workspace" type="hidden" />
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("settings.storeProfile")}</Text>
              <label>{t("settings.workspaceName")} <input name="displayName" maxLength={80} defaultValue={workspace.displayName ?? ""} /></label>
              <label>{t("settings.defaultLanguage")} <select name="locale" defaultValue={workspace.locale}>
                {locales.map((code) => <option key={code} value={code}>{localeMeta[code].label}</option>)}
              </select></label>
              <Text as="p" tone="subdued">{t("settings.defaultLanguageHelp")}</Text>
              <Text as="p" tone="subdued">{t("settings.reportsTime")}</Text>
              <InlineStack><Button submit disabled={busy}>{t("settings.saveProfile")}</Button></InlineStack>
            </BlockStack>
          </Form>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Team access</Text>
            <Text as="p">Shopify staff appear below when they open the app and request access.</Text>
            {members.length ? <DataTable
              columnContentTypes={["text", "text"]}
              headings={["Staff member", "Store role"]}
              rows={members.map((member) => [
                member.displayName || member.userId,
                <Form key={member.userId} method="post">
                  <input name="intent" value="member" type="hidden" />
                  <input name="userId" value={member.userId} type="hidden" />
                  <InlineStack gap="200">
                    <select key={member.role} name="role" aria-label={`Role for ${member.displayName || member.userId}`} defaultValue={member.role === "OWNER" ? "PENDING" : member.role}>
                      {assignableRoles.map((role) => <option key={role} value={role}>{roles[role]}</option>)}
                    </select>
                    <Button submit disabled={busy}>Apply</Button>
                  </InlineStack>
                </Form>,
              ])}
            /> : null}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Shopify plan and connection</Text>
            {subscriptions === null
              ? <Text as="p">Subscription status is currently unavailable.</Text>
              : subscriptions.length ? <InlineStack gap="200">{subscriptions.map(({ name, test }) => <Badge key={name}>{test ? `${name} (test)` : name}</Badge>)}</InlineStack>
                : <Text as="p">No active Shopify app subscription.</Text>}
            {pricingUrl ? <InlineStack><Button url={pricingUrl} target="_top">View plans in Shopify</Button></InlineStack> : null}
            {failed ? <Form method="post">
              <input name="intent" value="retry" type="hidden" /><Button submit disabled={busy}>{`Retry ${failed} failed sync job(s)`}</Button>
            </Form> : null}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Customer data requests</Text>
            {requests.length ? requests.map((entry) => (
              <Form key={entry.requestId} method="post">
                <input name="intent" value="privacy" type="hidden" />
                <input name="requestId" value={entry.requestId} type="hidden" />
                <InlineStack gap="300" blockAlign="center">
                  <Text as="p">Request {entry.requestId}</Text>
                  <Badge>{entry.status}</Badge>
                  <PrivateDownload
                    url={`/app/settings/privacy-export?requestId=${encodeURIComponent(entry.requestId)}`}
                    filename={`customer-request-${entry.requestId}.json`}
                    label="Download data"
                  />
                  {entry.status === "PENDING" ? <Button submit disabled={busy}>Mark fulfilled</Button> : null}
                </InlineStack>
              </Form>
            )) : <Text as="p">No requests received.</Text>}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
