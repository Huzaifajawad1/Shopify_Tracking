import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, BlockStack, Banner, Button, Card, InlineStack, Link, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { useI18n } from "../i18n/react";
import { Field, LogisticsFeedback, TrackingTimestamp } from "../components/logistics";
import "../components/logistics.css";
import { CourierRequestError } from "../services/couriers/http.server";
import { apiBaseOverrides, courierProvider, courierProviders, courierSignupLinks } from "../services/couriers/providers";
import { deleteShipperProfile, listShipperProfiles, saveShipperProfile } from "../services/couriers/shipper-profiles.server";
import { accountSettings } from "../services/couriers/registry.server";
import { fulfillmentScope, parseCourierScope, scopeNeeded, scopeStatus } from "../services/couriers/scopes";
import {
  addCourierAccount, publicAccountFields, saveAccountSettings, setDirectBooking, updateCourierAccount,
} from "../services/logistics/courier-accounts.server";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";

const credentialPrefix = "cred_";

/** Registry metadata the browser may see. Credentials are never sent back to it. */
const providerCatalog = Object.entries(courierProviders).map(([id, provider]) => ({
  id, name: provider.name, merchantPortal: provider.merchantPortal,
  signupUrl: courierSignupLinks.find((link) => link.provider === id)?.url ?? "",
  docsUrl: provider.docsUrl ?? "", supportUrl: provider.supportUrl ?? "", capabilities: [...provider.capabilities],
  credentialFields: provider.credentialFields.map(({ key, label, secret, help, optional, maxLength }) => ({ key, label, secret, help, optional, maxLength })),
  settingsFields: [...provider.settingsFields], apiEvidence: provider.apiEvidence,
}));

function credentialsFrom(form: FormData) {
  const credentials: Record<string, string> = {};
  for (const [name, value] of form.entries()) {
    if (name.startsWith(credentialPrefix) && typeof value === "string") credentials[name.slice(credentialPrefix.length)] = value.trim();
  }
  return credentials;
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role, scopes } = await requireStore(request);
  const access = await scopes.query();
  const [accounts, profiles, attempts, polls] = await Promise.all([
    db.courierAccount.findMany({
      where: { shop: session.shop }, select: publicAccountFields, orderBy: [{ provider: "asc" }, { label: "asc" }],
    }),
    listShipperProfiles(session.shop),
    db.courierBookingAttempt.findMany({
      where: { shop: session.shop }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 300,
      select: { accountId: true, state: true, createdAt: true },
    }),
    db.shipment.groupBy({
      by: ["accountId"], where: { shop: session.shop }, _max: { lastPolledAt: true, lastPaymentPolledAt: true },
    }),
  ]);
  // Newest attempt per account. The checklist shows only what the app recorded.
  const lastAttempt = new Map<string, { state: string; at: string }>();
  for (const attempt of attempts) {
    if (!lastAttempt.has(attempt.accountId)) lastAttempt.set(attempt.accountId, { state: attempt.state, at: attempt.createdAt.toISOString() });
  }
  const lastPolls = new Map(polls.map((row) => [row.accountId, {
    track: row._max.lastPolledAt?.toISOString() ?? null, payment: row._max.lastPaymentPolledAt?.toISOString() ?? null,
  }]));
  return {
    checklist: Object.fromEntries(accounts.map((account) => [account.id, {
      booking: lastAttempt.get(account.id) ?? null, track: lastPolls.get(account.id)?.track ?? null,
      payment: lastPolls.get(account.id)?.payment ?? null,
    }])),
    apiBaseDefaults: Object.fromEntries(Object.entries(apiBaseOverrides).map(([id, rule]) => [id, { production: rule.production, hosts: [...rule.hosts] }])),
    accounts: accounts.map(({ settings, ...account }) => ({ ...account, settings: accountSettings(settings) })),
    profiles: profiles.map(({ id, label, businessName, contactName, contactPhone, pickupAddress, city, isDefault }) => ({
      id, label, businessName, contactName, contactPhone, pickupAddress, city, isDefault,
    })),
    providers: providerCatalog,
    canEdit: role === "OWNER",
    fulfillment: scopeStatus(access, role, fulfillmentScope),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, scopes } = await requireStore(request, "owner");
  const form = await request.formData();
  const intent = textField(form, "intent");
  const { shop } = session;
  if (intent === "grant_scope") {
    const scope = parseCourierScope(form.get("scope"), [fulfillmentScope]);
    if (!scope) return { error: "Choose a valid Shopify access request." };
    const access = await scopes.query();
    if (!access.granted.includes(scope)) {
      if (!access.optional.includes(scope)) return { error: "This app installation does not offer that optional access." };
      await scopes.request([scope]);
    }
    return { message: "Shopify fulfilment access is active." };
  }
  try {
    if (intent === "add") {
      return { message: await addCourierAccount(
        shop, textField(form, "provider"), textField(form, "label"), textField(form, "mode"), credentialsFrom(form), textField(form, "apiBaseUrl"),
      ) };
    }
    if (intent === "pause" || intent === "resume" || intent === "check" || intent === "replace_credentials") {
      const apiBaseUrl = form.has("apiBaseUrl") ? textField(form, "apiBaseUrl") : undefined;
      return { message: await updateCourierAccount(shop, textField(form, "id"), intent, credentialsFrom(form), apiBaseUrl) };
    }
    if (intent === "save_settings") {
      const input: Record<string, string> = {};
      for (const key of ["originCity", "serviceType", "defaultWeightGrams", "shipperProfileId", "autoFulfill"]) input[key] = textField(form, key);
      return { message: await saveAccountSettings(shop, textField(form, "id"), input) };
    }
    if (intent === "enable_booking" || intent === "disable_booking") {
      return { message: await setDirectBooking(shop, textField(form, "id"), intent === "enable_booking") };
    }
    if (intent === "save_profile") {
      return {
        message: await saveShipperProfile(shop, textField(form, "id") || null, {
          label: textField(form, "label"), businessName: textField(form, "businessName"),
          contactName: textField(form, "contactName"), contactPhone: textField(form, "contactPhone"),
          pickupAddress: textField(form, "pickupAddress"), city: textField(form, "city"),
          isDefault: form.get("isDefault") === "on",
        }),
      };
    }
    if (intent === "delete_profile") return { message: await deleteShipperProfile(shop, textField(form, "id")) };
    return { error: "Choose a supported account action." };
  } catch (error) {
    if (error instanceof LogisticsInputError || error instanceof CourierRequestError) return { error: error.message };
    throw error;
  }
}

type Provider = ReturnType<typeof useLoaderData<typeof loader>>["providers"][number];

function CredentialInputs({ provider }: { provider: Provider }) {
  if (provider.id === "CALL_COURIER" || !provider.credentialFields.length) return null;
  return (
    <>
      {provider.credentialFields.map((field) => (
        <Field key={field.key} label={field.label}>
          <input
            name={`${credentialPrefix}${field.key}`} type={field.secret ? "password" : "text"}
            autoComplete={field.secret ? "new-password" : "off"} maxLength={field.maxLength ?? 1024} required={!field.optional}
          />
          {field.help && <span className="logistics-field-help">{field.help}</span>}
        </Field>
      ))}
    </>
  );
}

function ApiAddressField({ provider, rule, value }: {
  provider: string; rule: { production: string; hosts: string[] }; value?: string;
}) {
  const { t } = useI18n();
  return (
    <Field label={t("couriers.apiAddressOptional")}>
      <input name="apiBaseUrl" type="url" maxLength={200} defaultValue={value} placeholder={rule.production} dir="ltr" />
      <span className="logistics-field-help">
        {t("couriers.apiAddressHelp", { name: provider, address: rule.production })}
        {rule.hosts.length > 1 ? ` ${t("couriers.apiTestHelp", { name: provider })}` : ""}
      </span>
    </Field>
  );
}

const reachabilityLabel = "reachability only — cannot verify your account";

type Account = ReturnType<typeof useLoaderData<typeof loader>>["accounts"][number];
type Recorded = { booking: { state: string; at: string } | null; track: string | null; payment: string | null };

/** Steps for a first live run. Each shows the last result the app recorded, or says nothing was recorded. */
function GoLiveChecklist({ provider, account, recorded }: { provider: Provider; account: Account; recorded?: Recorded }) {
  const has = (capability: string) => provider.capabilities.includes(capability as never);
  const day = (value: string | Date) => new Date(value).toISOString().slice(0, 16).replace("T", " ");
  const connection = account.provider === "CALL_COURIER"
    ? (account.lastCheckedAt ? `Reachability checked ${day(account.lastCheckedAt)}. It cannot verify your account.` : "Not checked yet. This check proves reachability only.")
    : account.connectionStatus === "VERIFIED" ? `Verified ${account.lastCheckedAt ? day(account.lastCheckedAt) : ""}`.trim()
      : account.connectionStatus === "ERROR" ? `Failed: ${account.lastError ?? "see message above"}` : "Not verified yet.";
  const booking = recorded?.booking ? `Last attempt ${recorded.booking.state.toLowerCase()} on ${day(recorded.booking.at)}.` : "No booking attempt recorded.";
  const steps: { label: string; result: string }[] = [
    { label: "Check connection", result: connection },
    ...(has("cities") ? [{ label: "Confirm your cities are listed by the courier", result: "Not recorded. Check the spelling in the booking worksheet." }] : []),
    ...(has("book") ? [
      { label: "Book one low-value test parcel (Rs 100 to 500, your own address)", result: booking },
    ] : []),
    ...(has("cancel") ? [{ label: "Cancel the test parcel", result: "Not recorded. Confirm it in the courier portal." }] : []),
    ...(has("track") ? [{ label: "Track it", result: recorded?.track ? `Last tracking check ${day(recorded.track)}.` : "No tracking check recorded." }] : []),
    ...(has("label") ? [{ label: "Print its label", result: "Not recorded." }] : []),
    ...(has("payments") ? [{ label: "Check payment status after settlement", result: recorded?.payment ? `Last payment check ${day(recorded.payment)}.` : "No payment check recorded." }] : []),
  ];
  return (
    <details>
      <summary>Go live checklist</summary>
      <ol>
        {steps.map((step) => <li key={step.label}>{step.label}. <Text as="span" tone="subdued">{step.result}</Text></li>)}
      </ol>
    </details>
  );
}

function CapabilityBadges({ provider }: { provider: Provider }) {
  return (
    <InlineStack gap="100">
      {provider.capabilities.length
        ? provider.capabilities.map((capability) => <Badge key={capability} tone="info">{capability}</Badge>)
        : <Badge>{provider.id === "SELF" ? "Own riders" : "Portal and CSV"}</Badge>}
      {provider.capabilities.length > 0 && provider.apiEvidence !== "official" && (
        <Badge tone="attention">{provider.apiEvidence === "secondary" ? "Unofficial API source" : "API unconfirmed"}</Badge>
      )}
    </InlineStack>
  );
}

export default function Couriers() {
  const { accounts, profiles, providers, canEdit, fulfillment, checklist, apiBaseDefaults } = useLoaderData<typeof loader>();
  const { t } = useI18n();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const [selected, setSelected] = useState(providers[0]?.id ?? "POSTEX");
  const [mode, setMode] = useState("api");
  const selectedProvider = providers.find((entry) => entry.id === selected) ?? providers[0];
  const selectedApiRule = apiBaseDefaults[selectedProvider.id];
  const connectionMode = selectedApiRule ? mode : "manual";
  const providerFor = (id: string) => providers.find((entry) => entry.id === id) ?? providers[providers.length - 1];

  return (
    <Page title="Courier accounts">
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        {canEdit && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">{t("couriers.connectOwn")}</Text>
              <Text as="p" tone="subdued">{t("couriers.connectHelp")}</Text>
              <Form method="post" className="logistics-form-fields" key={selected}>
                <input name="intent" type="hidden" value="add" />
                <Field label={t("couriers.courier")}>
                  <select name="provider" value={selected} onChange={(event) => { setSelected(event.target.value); setMode("api"); }}>
                    {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
                  </select>
                </Field>
                <Field label={t("couriers.accountLabel")}>
                  <input name="label" required maxLength={80} />
                </Field>
                {selectedApiRule ? (
                  <Field label={t("couriers.connectionMode")}>
                    <select name="mode" value={connectionMode} onChange={(event) => setMode(event.target.value)}>
                      <option value="api">{t(selectedProvider.id === "CALL_COURIER" ? "couriers.publicTracking" : "couriers.connectApi")}</option>
                      <option value="manual">{t("couriers.portalCsv")}</option>
                    </select>
                  </Field>
                ) : <input type="hidden" name="mode" value="manual" />}
                {selectedProvider.signupUrl || selectedProvider.merchantPortal || selectedProvider.docsUrl || selectedProvider.supportUrl ? (
                  <div className="logistics-form-wide">
                    <InlineStack gap="300">
                      {selectedProvider.signupUrl && <Link url={selectedProvider.signupUrl} external>{t("couriers.openAccount", { name: selectedProvider.name })}</Link>}
                      {selectedProvider.merchantPortal && <Link url={selectedProvider.merchantPortal} external>{t("couriers.signIn", { name: selectedProvider.name })}</Link>}
                      {selectedProvider.docsUrl && <Link url={selectedProvider.docsUrl} external>{t("couriers.apiDocs", { name: selectedProvider.name })}</Link>}
                      {selectedProvider.supportUrl && <Link url={selectedProvider.supportUrl} external>{t("couriers.support", { name: selectedProvider.name })}</Link>}
                    </InlineStack>
                  </div>
                ) : null}
                {connectionMode === "api" && selectedApiRule ? (
                  <>
                    <ApiAddressField provider={selectedProvider.name} rule={selectedApiRule} />
                    <CredentialInputs provider={selectedProvider} />
                    <div className="logistics-form-wide"><CapabilityBadges provider={selectedProvider} /></div>
                  </>
                ) : <p className="logistics-form-wide"><Text as="span" tone="subdued">
                  {t(selectedProvider.id === "SELF" ? "couriers.ownRidersHelp" : "couriers.portalCsvHelp")}
                </Text></p>}
                <Button submit disabled={busy} variant="primary">
                  {t(connectionMode === "api" ? "couriers.saveConnection" : "couriers.addAccount")}
                </Button>
              </Form>
            </BlockStack>
          </Card>
        )}

        {canEdit && <ProfilesCard profiles={profiles} busy={busy} />}

        {!accounts.length && <Card><Text as="p">No courier accounts added.</Text></Card>}
        {accounts.map((account) => {
          const courier = courierProvider(account.provider);
          const provider = providerFor(account.provider);
          const canBook = provider.capabilities.includes("book");
          const hasApi = provider.capabilities.length > 0;
          const manual = account.connectionStatus === "MANUAL";
          const apiRule = apiBaseDefaults[account.provider];
          const reachabilityOnly = account.provider === "CALL_COURIER";
          return (
            <Card key={account.id}>
              <BlockStack gap="300">
                <InlineStack gap="300" blockAlign="center">
                  <Text as="h2" variant="headingMd">{courier.name} · {account.label}</Text>
                  <Badge tone={account.status === "PAUSED" ? "attention" : "success"}>
                    {account.status === "PAUSED" ? "Paused" : "Active"}
                  </Badge>
                  {account.connectionStatus !== "MANUAL" && (
                    <Badge tone={account.connectionStatus === "ERROR" ? "critical" : undefined}>
                      {reachabilityOnly ? reachabilityLabel : account.connectionStatus.toLowerCase()}
                    </Badge>
                  )}
                  {account.directBookingEnabled && <Badge tone="warning">Direct booking on</Badge>}
                </InlineStack>
                {manual && hasApi ? <Badge>{t("couriers.portalCsv")}</Badge> : <CapabilityBadges provider={provider} />}
                {!manual && apiRule && (
                  <Text as="p" tone="subdued">{t("couriers.apiAddress")} <bdi>{account.settings.apiBaseUrl ?? apiRule.production}</bdi></Text>
                )}
                {account.provider === "SELF" ? (
                  <Text as="p">Assign orders to riders on the <Link url="/app/riders">Riders page</Link>.</Text>
                ) : (
                  <>
                    <Text as="p">
                      {hasApi && !manual
                        ? "Courier settlement status is separate from bank verification. Capabilities above are what this connector supports."
                        : "This account uses its courier portal for carrier actions and waybill or tracking CSVs for intake."}
                    </Text>
                    <Text as="p">Start a booking batch in Shipments before booking in the courier portal. Use its order references when the portal supports them.</Text>
                  </>
                )}
                {account.lastCheckedAt && (
                  <Text as="p" tone={account.lastError ? "critical" : "subdued"}>
                    Checked <TrackingTimestamp value={account.lastCheckedAt} />
                    {account.lastError ? ` · ${account.lastError}` : ""}
                    {reachabilityOnly ? ` · ${reachabilityLabel}` : ""}
                  </Text>
                )}
                {hasApi && !manual && (
                  <GoLiveChecklist provider={provider} account={account} recorded={checklist[account.id]} />
                )}
                {courier.merchantPortal && <Link url={courier.merchantPortal} external>Courier portal</Link>}
                {canEdit && (
                  <InlineStack gap="300">
                    <Form method="post">
                      <input type="hidden" name="id" value={account.id} />
                      <input type="hidden" name="intent" value={account.status === "PAUSED" ? "resume" : "pause"} />
                      <Button submit disabled={busy}>{account.status === "PAUSED" ? "Resume" : "Pause"}</Button>
                    </Form>
                    {hasApi && account.status === "ACTIVE" && !manual && (
                      <Form method="post">
                        <input type="hidden" name="id" value={account.id} />
                        <input type="hidden" name="intent" value="check" />
                        <Button submit disabled={busy}>{reachabilityOnly ? `Check reachability (${reachabilityLabel})` : "Check connection"}</Button>
                      </Form>
                    )}
                  </InlineStack>
                )}
                {canEdit && hasApi && (manual || !reachabilityOnly) && (
                  <details key={manual ? "connect" : "rotate"}>
                    <summary>{t(manual ? "couriers.saveConnection" : "couriers.replaceCredentials")}</summary>
                    <Form method="post" className="logistics-form-fields">
                      <input type="hidden" name="id" value={account.id} />
                      <input type="hidden" name="intent" value="replace_credentials" />
                      {manual && apiRule && <ApiAddressField provider={courier.name} rule={apiRule} value={account.settings.apiBaseUrl} />}
                      <CredentialInputs provider={provider} />
                      <Button submit disabled={busy}>{t(manual ? "couriers.saveConnection" : "couriers.saveCredentials")}</Button>
                    </Form>
                  </details>
                )}
                {canBook && scopeNeeded(account.settings.autoFulfill === true, fulfillment) && (
                  <Banner tone="warning" title="Fulfilment access needed">
                    <BlockStack gap="200">
                      <Text as="p">
                        Auto-fulfilment needs Shopify fulfilment access. Bookings still work; orders won&apos;t be fulfilled until access is granted.
                      </Text>
                      {fulfillment.canRequest ? (
                        <Form method="post">
                          <input type="hidden" name="intent" value="grant_scope" />
                          <input type="hidden" name="scope" value={fulfillment.scope} />
                          <Button submit disabled={busy}>Grant access</Button>
                        </Form>
                      ) : (
                        <Text as="p" tone="subdued">Ask the store owner to grant access.</Text>
                      )}
                    </BlockStack>
                  </Banner>
                )}
                {canEdit && provider.settingsFields.length > 0 && (
                  <details>
                    <summary>Courier settings</summary>
                    <Form method="post" className="logistics-form-grid">
                      <input type="hidden" name="id" value={account.id} />
                      <input type="hidden" name="intent" value="save_settings" />
                      {provider.settingsFields.includes("originCity") && (
                        <Field label="Origin city"><input name="originCity" maxLength={60} defaultValue={account.settings.originCity ?? ""} /></Field>
                      )}
                      {provider.settingsFields.includes("serviceType") && (
                        <Field label="Service type"><input name="serviceType" maxLength={40} defaultValue={account.settings.serviceType ?? ""} /></Field>
                      )}
                      {provider.settingsFields.includes("defaultWeightGrams") && (
                        <Field label="Default parcel weight (grams)">
                          <input name="defaultWeightGrams" inputMode="numeric" maxLength={6} defaultValue={account.settings.defaultWeightGrams ?? ""} />
                        </Field>
                      )}
                      {provider.settingsFields.includes("shipperProfileId") && (
                        <Field label="Shipper profile">
                          <select name="shipperProfileId" defaultValue={account.settings.shipperProfileId ?? ""}>
                            <option value="">None</option>
                            {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
                          </select>
                        </Field>
                      )}
                      {canBook && (
                        <label>
                          <input type="checkbox" name="autoFulfill" defaultChecked={account.settings.autoFulfill === true} />
                          {" "}Fulfil the Shopify order with the tracking number after booking
                        </label>
                      )}
                      <Button submit disabled={busy}>Save settings</Button>
                    </Form>
                  </details>
                )}
                {canEdit && (
                  <BlockStack gap="200">
                    {canBook && !manual ? (
                      <>
                        <Banner tone="warning">
                          Direct booking sends buyer names, phones and addresses from Shopify to {courier.name} and creates real
                          parcels with the COD amount. Check the connection, book one test order and confirm it in the courier
                          portal before using bulk booking. Unclear results are held for review and are never retried automatically.
                        </Banner>
                        <Form method="post">
                          <input type="hidden" name="id" value={account.id} />
                          <input type="hidden" name="intent" value={account.directBookingEnabled ? "disable_booking" : "enable_booking"} />
                          <Button submit disabled={busy} tone={account.directBookingEnabled ? undefined : "critical"}>
                            {account.directBookingEnabled ? "Turn off direct booking" : "Turn on direct booking"}
                          </Button>
                        </Form>
                      </>
                    ) : hasApi && !manual ? (
                      <Text as="p" tone="subdued">Booking through the app is not available for this courier. Use the portal batch in Shipments.</Text>
                    ) : null}
                  </BlockStack>
                )}
              </BlockStack>
            </Card>
          );
        })}
      </BlockStack>
    </Page>
  );
}

type Profile = ReturnType<typeof useLoaderData<typeof loader>>["profiles"][number];

function ProfileForm({ profile, busy }: { profile?: Profile; busy: boolean }) {
  return (
    <Form method="post" className="logistics-form-grid">
      <input type="hidden" name="intent" value="save_profile" />
      {profile && <input type="hidden" name="id" value={profile.id} />}
      <Field label="Profile label"><input name="label" required maxLength={60} defaultValue={profile?.label} /></Field>
      <Field label="Business name"><input name="businessName" required maxLength={100} defaultValue={profile?.businessName} /></Field>
      <Field label="Contact name"><input name="contactName" required maxLength={100} defaultValue={profile?.contactName} /></Field>
      <Field label="Contact phone"><input name="contactPhone" required maxLength={20} defaultValue={profile?.contactPhone} /></Field>
      <Field label="Pickup address"><input name="pickupAddress" required maxLength={250} defaultValue={profile?.pickupAddress} /></Field>
      <Field label="City"><input name="city" required maxLength={60} defaultValue={profile?.city} /></Field>
      <label><input type="checkbox" name="isDefault" defaultChecked={profile?.isDefault} /> Default profile</label>
      <Button submit disabled={busy}>{profile ? "Save profile" : "Add profile"}</Button>
    </Form>
  );
}

function ProfilesCard({ profiles, busy }: { profiles: Profile[]; busy: boolean }) {
  return (
    <Card>
      <BlockStack gap="300">
        <Text as="h2" variant="headingMd">Shipper profiles</Text>
        <Text as="p" tone="subdued">Your own pickup details, sent to couriers when you book through the API.</Text>
        {profiles.map((profile) => (
          <details key={profile.id}>
            <summary>{profile.label}{profile.isDefault ? " (default)" : ""} · {profile.city}</summary>
            <BlockStack gap="200">
              <ProfileForm profile={profile} busy={busy} />
              <Form method="post">
                <input type="hidden" name="intent" value="delete_profile" />
                <input type="hidden" name="id" value={profile.id} />
                <Button submit disabled={busy} tone="critical">Delete profile</Button>
              </Form>
            </BlockStack>
          </details>
        ))}
        <details>
          <summary>Add shipper profile</summary>
          <ProfileForm busy={busy} />
        </details>
      </BlockStack>
    </Card>
  );
}
