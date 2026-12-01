import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link as RouteLink, useActionData, useLoaderData, useNavigation } from "react-router";
import { Badge, Banner, BlockStack, Button, Card, InlineStack, Page, Text } from "@shopify/polaris";
import db from "../db.server";
import { Field, LogisticsFeedback } from "../components/logistics";
import "../components/logistics.css";
import { formatMinorUnits } from "../services/channel-money";
import { deleteRule, getAutomationSettings, listRules, saveRule, setAutoBookEnabled } from "../services/couriers/automation/rules.server";
import { serializeConditions } from "../services/couriers/automation/rules";
import { orderTagScope, parseCourierScope, scopeNeeded, scopeStatus } from "../services/couriers/scopes";
import { courierProvider, hasCapability } from "../services/couriers/providers";
import { LogisticsInputError, textField } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";
import { hasStorePermission } from "../services/store-roles";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session, role, scopes } = await requireStore(request);
  const { shop } = session;
  const access = await scopes.query();
  const [settings, rules, accounts, options] = await Promise.all([
    getAutomationSettings(shop), listRules(shop),
    db.courierAccount.findMany({
      where: { shop, status: "ACTIVE" }, orderBy: { label: "asc" },
      select: { id: true, provider: true, label: true, directBookingEnabled: true, settings: true },
    }),
    db.bookingAccountOption.findMany({ where: { shop }, select: { accountId: true, tagOrders: true } }),
  ]);
  const tagged = new Set(options.filter((option) => option.tagOrders).map((option) => option.accountId));
  return {
    canEdit: hasStorePermission(role, "operations"), isOwner: hasStorePermission(role, "owner"),
    autoBookEnabled: settings.autoBookEnabled,
    tagScope: scopeStatus(access, role, orderTagScope),
    accounts: accounts.map((account) => ({
      id: account.id, provider: account.provider, label: account.label, canBook: hasCapability(account.provider, "book"),
      directBookingEnabled: account.directBookingEnabled,
      tagOrders: tagged.has(account.id) || (account.settings as { tagOrders?: unknown } | null)?.tagOrders === true,
    })),
    rules: rules.map(({ row, def }) => ({
      id: row.id, name: row.name, priority: row.priority, enabled: row.enabled, accountId: row.accountId, autoBook: row.autoBook,
      valid: def !== null,
      conditions: def ? serializeConditions(def.conditions) : null,
    })),
  };
}

function rupeesToMinor(value: string, label: string): string | null {
  const text = value.trim().replace(/,/g, "");
  if (!text) return null;
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) throw new LogisticsInputError(`${label} must be an amount in rupees, for example 1500 or 1500.50.`);
  const [whole, fraction = ""] = text.split(".");
  return `${whole}${fraction.padEnd(2, "0")}`;
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId, role, scopes } = await requireStore(request);
  const { shop } = session;
  const form = await request.formData();
  const intent = textField(form, "intent");
  try {
    if (intent === "grant_scope") {
      if (!hasStorePermission(role, "owner")) throw new Response("Only the store owner can request Shopify access.", { status: 403 });
      const scope = parseCourierScope(form.get("scope"), [orderTagScope]);
      if (!scope) return { error: "Choose a valid Shopify access request." };
      const access = await scopes.query();
      if (!access.granted.includes(scope)) {
        if (!access.optional.includes(scope)) return { error: "This app installation does not offer that optional access." };
        await scopes.request([scope]);
      }
      return { message: "Shopify order access is active." };
    }
    if (intent === "set_auto_book") {
      if (!hasStorePermission(role, "owner")) throw new Response("Only the store owner can turn automatic booking on or off.", { status: 403 });
      return { message: await setAutoBookEnabled(shop, actorId, form.get("enabled") === "on") };
    }
    if (!hasStorePermission(role, "operations")) throw new Response("This action requires an operations role.", { status: 403 });
    if (intent === "delete_rule") return { message: await deleteRule(shop, textField(form, "ruleId")) };
    if (intent === "tag_orders") {
      const accountId = textField(form, "accountId");
      const account = await db.courierAccount.findFirst({ where: { shop, id: accountId }, select: { id: true } });
      if (!account) throw new LogisticsInputError("Choose a courier account from this store.");
      const tagOrders = form.get("tagOrders") === "on";
      await db.bookingAccountOption.upsert({
        where: { shop_accountId: { shop, accountId } }, create: { shop, accountId, tagOrders }, update: { tagOrders },
      });
      return { message: tagOrders ? "Order tags are on for this account. Shopify needs the write_orders scope." : "Order tags are off for this account." };
    }
    if (intent === "save_rule") {
      const message = await saveRule(shop, actorId, {
        id: textField(form, "ruleId") || undefined,
        name: textField(form, "name"), priority: Number.parseInt(textField(form, "priority"), 10),
        enabled: form.get("enabled") === "on", accountId: textField(form, "accountId"), autoBook: form.get("autoBook") === "on",
        conditions: {
          paymentMethod: textField(form, "paymentMethod") || "ANY",
          citiesInclude: textField(form, "citiesInclude"), citiesExclude: textField(form, "citiesExclude"),
          minTotalMinor: rupeesToMinor(textField(form, "minTotal"), "Minimum total"),
          maxTotalMinor: rupeesToMinor(textField(form, "maxTotal"), "Maximum total"),
          maxRiskLevel: textField(form, "maxRiskLevel"), requireCodConfirmed: form.get("requireCodConfirmed") === "on",
        },
      });
      return { message };
    }
    return { error: "Choose a supported action." };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { error: error.message };
    throw error;
  }
}

type RuleView = ReturnType<typeof useLoaderData<typeof loader>>["rules"][number];
type AccountView = ReturnType<typeof useLoaderData<typeof loader>>["accounts"][number];

function minorToRupees(value: string | null) {
  return value ? (Number(value) / 100).toString() : "";
}

function RuleForm({ rule, accounts, busy, nextPriority }: { rule?: RuleView; accounts: AccountView[]; busy: boolean; nextPriority: number }) {
  const c = rule?.conditions;
  return (
    <Form method="post" className="logistics-form-grid">
      <input type="hidden" name="intent" value="save_rule" />
      {rule && <input type="hidden" name="ruleId" value={rule.id} />}
      <Field label="Rule name"><input name="name" required maxLength={80} defaultValue={rule?.name ?? ""} /></Field>
      <Field label="Priority (1 is checked first)"><input name="priority" type="number" min={1} max={10000} required defaultValue={rule?.priority ?? nextPriority} /></Field>
      <Field label="Courier account">
        <select name="accountId" required defaultValue={rule?.accountId ?? ""}>
          <option value="">Choose an account</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>{courierProvider(account.provider).name} · {account.label}{account.canBook ? "" : " (no API booking)"}</option>
          ))}
        </select>
      </Field>
      <Field label="Payment method">
        <select name="paymentMethod" defaultValue={c?.paymentMethod ?? "ANY"}>
          <option value="ANY">Any</option><option value="COD">Cash on delivery</option><option value="PREPAID">Prepaid</option>
        </select>
      </Field>
      <Field label="Only these cities (comma separated, empty for all)"><input name="citiesInclude" defaultValue={c?.citiesInclude.join(", ") ?? ""} /></Field>
      <Field label="Never these cities"><input name="citiesExclude" defaultValue={c?.citiesExclude.join(", ") ?? ""} /></Field>
      <Field label="Minimum order total (PKR)"><input name="minTotal" inputMode="decimal" defaultValue={minorToRupees(c?.minTotalMinor ?? null)} /></Field>
      <Field label="Maximum order total (PKR)"><input name="maxTotal" inputMode="decimal" defaultValue={minorToRupees(c?.maxTotalMinor ?? null)} /></Field>
      <Field label="Highest allowed risk (orders without a risk check never match)">
        <select name="maxRiskLevel" defaultValue={c?.maxRiskLevel ?? ""}>
          <option value="">Do not check risk</option><option value="LOW">Low only</option>
          <option value="MEDIUM">Low or medium</option><option value="HIGH">Any assessed order</option>
        </select>
      </Field>
      <label><input type="checkbox" name="requireCodConfirmed" defaultChecked={c?.requireCodConfirmed ?? false} /> COD orders need a buyer confirmation</label>
      <label><input type="checkbox" name="autoBook" defaultChecked={rule?.autoBook ?? false} /> Book automatically (otherwise only suggest the account)</label>
      <label><input type="checkbox" name="enabled" defaultChecked={rule?.enabled ?? true} /> Enabled</label>
      <Button submit variant={rule ? undefined : "primary"} disabled={busy}>{rule ? "Save rule" : "Add rule"}</Button>
    </Form>
  );
}

function summary(rule: RuleView) {
  const c = rule.conditions;
  if (!c) return "These conditions are invalid and never match. Edit and save the rule.";
  const parts = [c.paymentMethod === "ANY" ? "any payment" : c.paymentMethod];
  if (c.citiesInclude.length) parts.push(`in ${c.citiesInclude.join(", ")}`);
  if (c.citiesExclude.length) parts.push(`not in ${c.citiesExclude.join(", ")}`);
  if (c.minTotalMinor) parts.push(`from ${formatMinorUnits(c.minTotalMinor, "PKR")}`);
  if (c.maxTotalMinor) parts.push(`up to ${formatMinorUnits(c.maxTotalMinor, "PKR")}`);
  if (c.maxRiskLevel) parts.push(`risk ${c.maxRiskLevel.toLowerCase()} or lower`);
  if (c.requireCodConfirmed) parts.push("COD confirmed");
  return parts.join(" · ");
}

export default function BookingRules() {
  const { canEdit, isOwner, autoBookEnabled, tagScope, accounts, rules } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state === "submitting";
  const nextPriority = (rules.at(-1)?.priority ?? 0) + 10;
  const name = (id: string) => accounts.find((account) => account.id === id)?.label ?? "Unavailable account";
  return (
    <Page title="Booking rules" subtitle="Suggest or automatically book a courier account for ready orders"
      backAction={{ content: "Shipments", url: "/app/shipments" }}>
      <BlockStack gap="400">
        <LogisticsFeedback result={result} />
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Automatic booking</Text>
            <Text as="p" tone="subdued">
              When on, the worker checks ready orders every 10 minutes and queues bookings for rules set to book automatically.
              Each order gets one automatic try. Direct booking must be on for the account, and ambiguous courier replies still go to manual review.
            </Text>
            <Form method="post">
              <input type="hidden" name="intent" value="set_auto_book" />
              <InlineStack gap="300" blockAlign="center">
                <label><input type="checkbox" name="enabled" defaultChecked={autoBookEnabled} disabled={!isOwner} /> Allow automatic booking</label>
                <Button submit disabled={!isOwner || busy}>Save</Button>
                {!isOwner && <Text as="span" tone="subdued">Only the store owner can change this.</Text>}
              </InlineStack>
            </Form>
          </BlockStack>
        </Card>
        {canEdit && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Shopify order tags</Text>
              <Text as="p" tone="subdued">
                Adds courier:&lt;courier&gt; and cn:&lt;tracking&gt; tags after a booking. This needs the write_orders access scope. A tag failure never undoes a booking and is shown in the shipment log.
              </Text>
              {scopeNeeded(accounts.some((account) => account.tagOrders), tagScope) && (
                <Banner tone="warning" title="Order access needed">
                  <BlockStack gap="200">
                    <Text as="p">
                      Order tagging needs Shopify order access. Bookings still work; orders won&apos;t be tagged until access is granted.
                    </Text>
                    {tagScope.canRequest && isOwner ? (
                      <Form method="post">
                        <input type="hidden" name="intent" value="grant_scope" />
                        <input type="hidden" name="scope" value={tagScope.scope} />
                        <Button submit disabled={busy}>Grant access</Button>
                      </Form>
                    ) : (
                      <Text as="p" tone="subdued">Ask the store owner to grant access.</Text>
                    )}
                  </BlockStack>
                </Banner>
              )}
              {accounts.length === 0 && <Text as="p">No active courier accounts.</Text>}
              {accounts.map((account) => (
                <Form key={account.id} method="post">
                  <input type="hidden" name="intent" value="tag_orders" />
                  <input type="hidden" name="accountId" value={account.id} />
                  <InlineStack gap="300" blockAlign="center">
                    <label><input type="checkbox" name="tagOrders" defaultChecked={account.tagOrders} /> {courierProvider(account.provider).name} · {account.label}</label>
                    <Button submit disabled={busy}>Save</Button>
                  </InlineStack>
                </Form>
              ))}
            </BlockStack>
          </Card>
        )}
        {rules.map((rule) => (
          <Card key={rule.id}>
            <BlockStack gap="200">
              <InlineStack align="space-between" blockAlign="center" gap="200">
                <Text as="h2" variant="headingMd">{rule.priority}. {rule.name}</Text>
                <InlineStack gap="200">
                  <Badge tone={rule.enabled ? "success" : undefined}>{rule.enabled ? "Enabled" : "Disabled"}</Badge>
                  <Badge tone={rule.autoBook ? "attention" : "info"}>{rule.autoBook ? "Books automatically" : "Suggests only"}</Badge>
                </InlineStack>
              </InlineStack>
              <Text as="p" tone="subdued">{name(rule.accountId)} · {summary(rule)}</Text>
              {canEdit && (
                <details>
                  <summary>Edit rule</summary>
                  <BlockStack gap="300">
                    <RuleForm rule={rule} accounts={accounts} busy={busy} nextPriority={nextPriority} />
                    <Form method="post">
                      <input type="hidden" name="intent" value="delete_rule" />
                      <input type="hidden" name="ruleId" value={rule.id} />
                      <Button submit tone="critical" disabled={busy}>Delete rule</Button>
                    </Form>
                  </BlockStack>
                </details>
              )}
            </BlockStack>
          </Card>
        ))}
        {rules.length === 0 && <Card><Text as="p">No rules yet. Rules are checked in priority order and the first match decides the account.</Text></Card>}
        {canEdit && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Add a rule</Text>
              <RuleForm accounts={accounts} busy={busy} nextPriority={nextPriority} />
              <RouteLink to="/app/city-mapping">Check city mapping before turning on automatic booking</RouteLink>
            </BlockStack>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
