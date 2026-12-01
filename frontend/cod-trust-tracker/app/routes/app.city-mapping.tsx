import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { Field, LogisticsFeedback, TrackingTimestamp } from "../components/logistics";
import "../components/logistics.css";
import {
  deleteCityAlias, loadCityList, requestCityRefresh, saveCityAlias, unmatchedCities,
} from "../services/couriers/automation/city-cache.server";
import { courierProvider, hasCapability } from "../services/couriers/providers";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role } = await requireStore(request);
  const { shop } = session;
  const accounts = (await db.courierAccount.findMany({
    where: { shop, status: "ACTIVE" }, orderBy: { label: "asc" }, select: { id: true, provider: true, label: true },
  })).filter((account) => hasCapability(account.provider, "cities"));
  const requested = new URL(request.url).searchParams.get("accountId");
  const account = accounts.find((entry) => entry.id === requested) ?? accounts[0] ?? null;
  if (!account) return { canEdit: false, accounts, account: null, fetchedAt: null, cityCount: 0, unmatched: [], cities: [], aliases: [] };
  const [list, newest, aliases] = await Promise.all([
    unmatchedCities(shop, account.id),
    db.courierCityCache.findFirst({ where: { shop, accountId: account.id }, orderBy: { fetchedAt: "desc" }, select: { fetchedAt: true } }),
    db.courierCityAlias.findMany({ where: { shop, accountId: account.id }, orderBy: { fromNormalized: "asc" }, take: 200 }),
  ]);
  const cities = await loadCityList(shop, account.id);
  const names = new Map(cities.map((city) => [city.code, city.name]));
  return {
    canEdit: hasStorePermission(role, "operations"), accounts, account, fetchedAt: newest?.fetchedAt ?? null, cityCount: list.cityCount,
    unmatched: list.unmatched,
    cities: cities.map((city) => ({ code: city.code, name: city.name })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 3000),
    aliases: aliases.map((alias) => ({ id: alias.id, from: alias.fromNormalized, cityName: names.get(alias.cityCode) ?? "Not in the current list" })),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "operations");
  const { shop } = session;
  const form = await request.formData();
  const intent = textField(form, "intent");
  const accountId = textField(form, "accountId");
  try {
    const account = await db.courierAccount.findFirst({ where: { shop, id: accountId, status: "ACTIVE" }, select: { provider: true } });
    if (!account || !hasCapability(account.provider, "cities")) throw new LogisticsInputError("Choose an active courier account that publishes a city list.");
    if (intent === "refresh") {
      const queued = await requestCityRefresh(shop);
      return { message: queued ? "City refresh queued. The list updates when the worker has run it." : "A city refresh is already queued." };
    }
    if (intent === "save_alias") {
      const from = textField(form, "from");
      const name = textField(form, "cityName");
      const match = (await loadCityList(shop, accountId)).find((city) => city.name === name);
      if (!match) throw new LogisticsInputError("Choose a city from the courier's list.");
      return { message: await saveCityAlias(shop, actorId, accountId, from, match.code) };
    }
    if (intent === "delete_alias") return { message: await deleteCityAlias(shop, accountId, textField(form, "aliasId")) };
    return { error: "Choose a supported action." };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

export default function CityMapping() {
  const { canEdit, accounts, account, fetchedAt, cityCount, unmatched, cities, aliases } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  return (
    <Page title="City mapping" subtitle="Match Shopify cities to each courier's city list" backAction={{ content: "Shipments", url: "/app/shipments" }}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        {!account ? (
          <Card><Text as="p">No active courier account publishes a city list. City mapping applies to couriers with city support.</Text></Card>
        ) : (
          <>
            <Card>
              <BlockStack gap="300">
                <Form method="get" className="logistics-form-grid">
                  <Field label="Courier account">
                    <select name="accountId" defaultValue={account.id}>
                      {accounts.map((entry) => <option key={entry.id} value={entry.id}>{courierProvider(entry.provider).name} · {entry.label}</option>)}
                    </select>
                  </Field>
                  <Button submit>Show</Button>
                </Form>
                <Text as="p">
                  {cityCount ? `${cityCount} courier cities cached` : "No courier city list is cached yet"}
                  {fetchedAt ? <> · refreshed <TrackingTimestamp value={fetchedAt} /></> : null}.
                  {" "}Bookings keep the Shopify city until a list is cached, then a city that does not match fails with a clear message instead of reaching the courier.
                </Text>
                {canEdit && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="refresh" />
                    <input type="hidden" name="accountId" value={account.id} />
                    <InlineStack><Button submit disabled={busy}>Refresh city list</Button></InlineStack>
                  </Form>
                )}
              </BlockStack>
            </Card>
            <Card>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">Cities that do not match</Text>
                {!cityCount && <Text as="p" tone="subdued">Refresh the city list first.</Text>}
                {cityCount > 0 && unmatched.length === 0 && <Text as="p">Every recent city matches this courier&apos;s list.</Text>}
                {unmatched.map((row) => (
                  <Form key={row.key} method="post" className="logistics-form-grid">
                    <input type="hidden" name="intent" value="save_alias" />
                    <input type="hidden" name="accountId" value={account.id} />
                    <input type="hidden" name="from" value={row.city} />
                    <Text as="p">
                      {row.city} · {row.orders} recent order(s){row.failedBookings ? ` · ${row.failedBookings} failed booking(s)` : ""}
                      {row.reason === "ambiguous" ? ` · matches several: ${row.candidates.join(", ")}` : ""}
                    </Text>
                    {canEdit && (
                      <>
                        <Field label="Courier city">
                          <input name="cityName" list="courier-cities" required maxLength={120} defaultValue={row.candidates[0] ?? ""} />
                        </Field>
                        <Button submit disabled={busy}>Save mapping</Button>
                      </>
                    )}
                  </Form>
                ))}
                <datalist id="courier-cities">{cities.map((city) => <option key={city.code} value={city.name} />)}</datalist>
              </BlockStack>
            </Card>
            <Card>
              <BlockStack gap="200">
                <Text as="h2" variant="headingMd">Saved mappings</Text>
                {aliases.length === 0 && <Text as="p" tone="subdued">No mappings saved for this account.</Text>}
                {aliases.map((alias) => (
                  <InlineStack key={alias.id} gap="300" blockAlign="center">
                    <Text as="span">{alias.from} → {alias.cityName}</Text>
                    {canEdit && (
                      <Form method="post">
                        <input type="hidden" name="intent" value="delete_alias" />
                        <input type="hidden" name="accountId" value={account.id} />
                        <input type="hidden" name="aliasId" value={alias.id} />
                        <Button submit tone="critical" disabled={busy}>Remove</Button>
                      </Form>
                    )}
                  </InlineStack>
                ))}
              </BlockStack>
            </Card>
          </>
        )}
      </BlockStack>
    </Page>
  );
}
