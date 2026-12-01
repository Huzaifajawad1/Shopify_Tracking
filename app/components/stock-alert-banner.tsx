import { Banner, BlockStack, Text } from "@shopify/polaris";
import { Link } from "react-router";

export interface StockAlert {
  id: string; label: string; locationName: string; available: number; threshold: number;
  leadTimeDays: number; suggestedQuantity: number; averageDailySales: number; salesKnown: boolean;
}

export function StockAlertBanner({ alerts }: { alerts: StockAlert[] }) {
  if (!alerts.length) return null;
  return (
    <Banner tone="warning" title={`${alerts.length} watched item${alerts.length === 1 ? " is" : "s are"} low on stock`}>
      <BlockStack gap="100">
        {alerts.slice(0, 5).map((alert) => (
          <Text as="p" key={alert.id}>
            {alert.label} at {alert.locationName}: {alert.available} left (alert at {alert.threshold}).{" "}
            {alert.salesKnown
              ? `Selling about ${alert.averageDailySales.toFixed(1)} a day; with a ${alert.leadTimeDays}-day lead time, reorder ${alert.suggestedQuantity}.`
              : "Add a SKU in Shopify to get a reorder suggestion."}
          </Text>
        ))}
        {alerts.length > 5 && <Text as="p">and {alerts.length - 5} more.</Text>}
        <Link to="/app/inventory/watch">Open the stock watchlist</Link>
      </BlockStack>
    </Banner>
  );
}
