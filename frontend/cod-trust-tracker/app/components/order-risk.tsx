import { Badge, BlockStack, InlineStack, Text } from "@shopify/polaris";
import { describeReason, type RiskLevel } from "../services/order-risk/rules";

const tones = { LOW: "success", MEDIUM: "attention", HIGH: "critical" } as const;
const labels = { LOW: "Low risk", MEDIUM: "Medium risk", HIGH: "High risk" } as const;

export function RiskLevelBadge({ level }: { level: RiskLevel }) {
  return <Badge tone={tones[level]}>{labels[level]}</Badge>;
}

export interface OrderRiskView {
  score: number;
  level: RiskLevel;
  reasons: string[];
  duplicateOfOrderIds?: string[];
  holdRecommended?: boolean;
  assessedAt?: string;
}

/** Per-order panel. Pass null when the order has not been assessed yet. */
export function OrderRiskPanel({ risk }: { risk: OrderRiskView | null }) {
  if (!risk) return <Text as="p" tone="subdued">Not assessed yet.</Text>;
  return (
    <BlockStack gap="150">
      <InlineStack gap="200" blockAlign="center">
        <RiskLevelBadge level={risk.level} />
        <Text as="span" tone="subdued">Score {risk.score}/100</Text>
        {risk.holdRecommended && <Badge tone="warning">Hold recommended</Badge>}
      </InlineStack>
      {risk.reasons.length > 0 && (
        <ul style={{ margin: 0, paddingInlineStart: 18 }}>
          {risk.reasons.map((reason) => <li key={reason}>{describeReason(reason)}</li>)}
        </ul>
      )}
      {Boolean(risk.duplicateOfOrderIds?.length) && (
        <Text as="p" tone="subdued">Possible duplicate of {risk.duplicateOfOrderIds?.length} recent order(s).</Text>
      )}
    </BlockStack>
  );
}
