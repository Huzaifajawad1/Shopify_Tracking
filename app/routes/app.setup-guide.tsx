import { Badge, BlockStack, Card, InlineStack, Page, Text } from "@shopify/polaris";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { fill, setupGuideText, type GuideStatus } from "../i18n/setup-guide";
import { useI18n } from "../i18n/react";
import { computeGuide, detailText, guideProgress } from "../services/setup-guide";
import { readSetupFacts } from "../services/setup-guide.server";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session: { shop }, scopes } = await requireStore(request, "view");
  const access = await scopes.query();
  const items = computeGuide(await readSetupFacts(shop, access.granted));
  return { items, progress: guideProgress(items) };
}

const tones: Record<GuideStatus, "success" | "critical" | "attention" | "info" | undefined> = {
  done: "success", todo: "attention", attention: "critical", optional: undefined, unknown: "info",
};

// The language comes from the app frame toggle (useI18n); direction and lang are set by the frame wrapper.
export default function SetupGuide() {
  const { items, progress } = useLoaderData<typeof loader>();
  const { locale } = useI18n();
  const text = setupGuideText[locale];
  return (
    <Page title={text.heading}>
      <BlockStack gap="400">
        <Card><BlockStack gap="200">
          <Text as="p">{text.intro}</Text>
          <Text as="p" fontWeight="semibold">{fill(text.progress, progress)}</Text>
        </BlockStack></Card>
        {items.map((entry) => {
          const detail = detailText(entry, locale);
          return <Card key={entry.id}><BlockStack gap="100">
            <InlineStack gap="200" blockAlign="center">
              <Text as="h2" variant="headingMd">{text.items[entry.id].title}</Text>
              <Badge tone={tones[entry.status]}>{text.status[entry.status]}</Badge>
            </InlineStack>
            <Text as="p" tone="subdued">{text.items[entry.id].help}</Text>
            {detail ? <Text as="p">{detail}</Text> : null}
            <Link to={entry.to}>{text.open}</Link>
          </BlockStack></Card>;
        })}
      </BlockStack>
    </Page>
  );
}
