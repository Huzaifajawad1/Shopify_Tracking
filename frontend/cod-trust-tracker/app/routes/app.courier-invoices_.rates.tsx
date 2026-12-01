import { Banner, BlockStack, Button, Card, Page, Text } from "@shopify/polaris";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Form, useActionData, useLoaderData, useNavigation } from "react-router";
import db from "../db.server";
import { requireStore } from "../services/store-access.server";
import { formatMinorUnits as money } from "../services/channel-money";
import { CourierInvoiceError } from "../services/courier-invoices";
import { bpsToPercentText, minorToRupeeText, slabsToText } from "../services/courier-invoices-rate-card";
import { loadRateCard, saveRateCard } from "../services/courier-invoices-rate-card.server";
import { financeField, readFinanceForm } from "../services/finance.server";
import { FinanceInputError } from "../services/finance";
import styles from "../styles/finance.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await requireStore(request, "finance");
  const accounts = await db.courierAccount.findMany({
    where: { shop: session.shop }, select: { id: true, label: true, provider: true }, orderBy: [{ provider: "asc" }, { label: "asc" }],
  });
  const cards = await Promise.all(accounts.map(async (account) => {
    const card = await loadRateCard(session.shop, account.id);
    return {
      ...account,
      saved: card !== null,
      all: card ? slabsToText(card.slabs, "ALL") : "",
      sameCity: card ? slabsToText(card.slabs, "SAME_CITY") : "",
      otherCity: card ? slabsToText(card.slabs, "OTHER_CITY") : "",
      codFeePercent: card ? bpsToPercentText(card.codFeeBps) : "",
      codFeeMinRupees: card ? minorToRupeeText(card.codFeeMinMinor) : "",
      fuelPercent: card ? bpsToPercentText(card.fuelSurchargeBps) : "",
      toleranceMinor: (card?.toleranceMinor ?? 1000n).toString(),
      toleranceRupees: minorToRupeeText(card?.toleranceMinor ?? 1000n),
    };
  }));
  return { cards };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, actorId } = await requireStore(request, "finance");
  try {
    const form = await readFinanceForm(request);
    const text = (name: string) => (typeof form.get(name) === "string" ? String(form.get(name)) : "");
    const message = await saveRateCard({ shop: session.shop, actorId }, {
      accountId: financeField(form.get("accountId"), "Courier account"),
      all: text("all"), sameCity: text("sameCity"), otherCity: text("otherCity"),
      codFeePercent: text("codFeePercent"), codFeeMinRupees: text("codFeeMinRupees"),
      fuelPercent: text("fuelPercent"), toleranceRupees: text("toleranceRupees"),
    });
    return { ok: true as const, message };
  } catch (error) {
    if (error instanceof CourierInvoiceError || error instanceof FinanceInputError) {
      return data({ ok: false as const, message: error.message }, { status: 400 });
    }
    throw error;
  }
};

export default function CourierRateCards() {
  const { cards } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  return (
    <Page title="Courier rate cards" backAction={{ content: "Courier invoices", url: "/app/courier-invoices" }}>
      <BlockStack gap="400">
        {result && <Banner tone={result.ok ? "success" : "critical"}><p>{result.message}</p></Banner>}
        <Banner tone="info">
          <p>
            Type in the rates from your courier contract. They are used only to check courier invoices and are never sent to a courier.
            Enter one slab per line as &quot;up to grams = rupees&quot;, for example &quot;500 = 180&quot;. A parcel at exactly a slab limit uses that slab.
            Use the all-cities table, or separate same-city and other-city tables. Expected freight = slab + COD fee + fuel surcharge (on freight),
            each rounded half up per line.
          </p>
        </Banner>
        {!cards.length && <Card><Text as="p">Add a courier account first.</Text></Card>}
        {cards.map((card) => (
          <Card key={card.id}>
            <Form method="post" className={styles.form}>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">{card.provider} · {card.label} {card.saved ? "" : "(no rate card yet)"}</Text>
                <input type="hidden" name="accountId" value={card.id} />
                <label>All cities (grams = rupees)<textarea name="all" rows={5} defaultValue={card.all} /></label>
                <label>Same city only (optional)<textarea name="sameCity" rows={4} defaultValue={card.sameCity} /></label>
                <label>Other cities only (optional)<textarea name="otherCity" rows={4} defaultValue={card.otherCity} /></label>
                <div className={styles.inlineForm}>
                  <label>COD fee % of COD<input name="codFeePercent" inputMode="decimal" defaultValue={card.codFeePercent} /></label>
                  <label>Minimum COD fee (Rs)<input name="codFeeMinRupees" inputMode="decimal" defaultValue={card.codFeeMinRupees} /></label>
                  <label>Fuel surcharge % of freight<input name="fuelPercent" inputMode="decimal" defaultValue={card.fuelPercent} /></label>
                  <label>Flag when off by more than (Rs)<input name="toleranceRupees" inputMode="decimal" defaultValue={card.toleranceRupees} /></label>
                </div>
                <Text as="p" tone="subdued">Current tolerance {money(card.toleranceMinor, "PKR")}. Default Rs 10.</Text>
                <Button submit disabled={busy}>Save rate card</Button>
              </BlockStack>
            </Form>
          </Card>
        ))}
      </BlockStack>
    </Page>
  );
}
