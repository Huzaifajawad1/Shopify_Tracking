import {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { Page, Layout, Card, BlockStack, Text, InlineGrid, Badge, Box } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);

  return null;
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const color = ["Red", "Orange", "Yellow", "Green"][
    Math.floor(Math.random() * 4)
  ];
  const response = await admin.graphql(
    `#graphql
      mutation populateProduct($product: ProductCreateInput!) {
        productCreate(product: $product) {
          product {
            id
            title
            handle
            status
            variants(first: 10) {
              edges {
                node {
                  id
                  price
                  barcode
                  createdAt
                }
              }
            }
          }
        }
      }`,
    {
      variables: {
        product: {
          title: `${color} Snowboard`,
        },
      },
    },
  );
  const responseJson = await response.json();

  const product = responseJson.data!.productCreate!.product!;
  const variantId = product.variants.edges[0]!.node!.id!;

  const variantResponse = await admin.graphql(
    `#graphql
    mutation shopifyReactRouterTemplateUpdateVariant($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) {
        productVariants {
          id
          price
          barcode
          createdAt
        }
      }
    }`,
    {
      variables: {
        productId: product.id,
        variants: [{ id: variantId, price: "100.00" }],
      },
    },
  );

  const variantResponseJson = await variantResponse.json();

  return {
    product: responseJson!.data!.productCreate!.product,
    variant:
      variantResponseJson!.data!.productVariantsBulkUpdate!.productVariants,
  };
};

// Mock Data for Charts (In real app, fetch from loader)
const orderData = [
  { name: 'Mon', orders: 12 },
  { name: 'Tue', orders: 19 },
  { name: 'Wed', orders: 3 },
  { name: 'Thu', orders: 5 },
  { name: 'Fri', orders: 2 },
  { name: 'Sat', orders: 20 },
  { name: 'Sun', orders: 15 },
];

const trustData = [
  { name: 'Low Risk', value: 400, color: '#008060' },
  { name: 'Medium Risk', value: 300, color: '#FFEA8A' },
  { name: 'High Risk', value: 100, color: '#D82C0D' },
];

export default function Index() {
  return (
    <Page fullWidth>
      <TitleBar title="COD Trust Tracker Dashboard" />
      <BlockStack gap="800">

        {/* Header Stats */}
        <Layout>
          <Layout.Section>
            <InlineGrid columns={3} gap="400">
              <Card>
                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm" fontWeight="medium" tone="subdued">Total Orders</Text>
                  <Text as="p" variant="heading2xl">1,234</Text>
                  <Badge tone="success">+12% from last week</Badge>
                </BlockStack>
              </Card>
              <Card>
                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm" fontWeight="medium" tone="subdued">Avg Trust Score</Text>
                  <Text as="p" variant="heading2xl">85</Text>
                  <Badge tone="info">Stable</Badge>
                </BlockStack>
              </Card>
              <Card>
                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm" fontWeight="medium" tone="subdued">Risky Customers Blocked</Text>
                  <Text as="p" variant="heading2xl">42</Text>
                  <Badge tone="critical">Saved ~$200 in fees</Badge>
                </BlockStack>
              </Card>
            </InlineGrid>
          </Layout.Section>
        </Layout>

        {/* Charts Section */}
        <Layout>
          <Layout.Section variant="oneHalf">
            <Card>
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">Weekly Order Volume</Text>
                <Box minHeight="300px">
                  <ResponsiveContainer width="100%" height={300}>
                    <BarChart data={orderData}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="name" axisLine={false} tickLine={false} />
                      <YAxis axisLine={false} tickLine={false} />
                      <Tooltip cursor={{ fill: 'transparent' }} />
                      <Bar dataKey="orders" fill="#008060" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </Box>
              </BlockStack>
            </Card>
          </Layout.Section>

          <Layout.Section variant="oneHalf">
            <Card>
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">Customer Risk Distribution</Text>
                <div style={{ minHeight: "300px", display: 'flex', justifyContent: 'center' }}>
                  <ResponsiveContainer width="100%" height={300}>
                    <PieChart>
                      <Pie
                        data={trustData}
                        cx="50%"
                        cy="50%"
                        innerRadius={60}
                        outerRadius={80}
                        paddingAngle={5}
                        dataKey="value"
                      >
                        {trustData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <InlineGrid columns={3} gap="200">
                  {trustData.map((entry) => (
                    <BlockStack key={entry.name} align="center">
                      <div style={{ width: 10, height: 10, borderRadius: '50%', backgroundColor: entry.color, marginBottom: 4 }} />
                      <Text as="span" variant="bodySm" tone="subdued">{entry.name}</Text>
                    </BlockStack>
                  ))}
                </InlineGrid>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>

        {/* Quick Actions */}
        <Layout>
          <Layout.Section>
            <Card>
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">Quick Actions</Text>
                <InlineGrid columns={4} gap="400">
                  <a href="/app/couriers" style={{ textDecoration: 'none' }}>
                    <Box padding="400" background="bg-surface-secondary" borderRadius="200">
                      <BlockStack align="center" gap="200">
                        <Text as="h3" variant="headingSm">Connect Courier</Text>
                        <Text as="p" variant="bodySm" tone="subdued">Manage API Keys</Text>
                      </BlockStack>
                    </Box>
                  </a>
                  <a href="/app/customers" style={{ textDecoration: 'none' }}>
                    <Box padding="400" background="bg-surface-secondary" borderRadius="200">
                      <BlockStack align="center" gap="200">
                        <Text as="h3" variant="headingSm">Lookup Customer</Text>
                        <Text as="p" variant="bodySm" tone="subdued">Check Trust Score</Text>
                      </BlockStack>
                    </Box>
                  </a>
                  <a href="/app/api/sync" target="_blank" style={{ textDecoration: 'none' }}>
                    <Box padding="400" background="bg-surface-secondary" borderRadius="200">
                      <BlockStack align="center" gap="200">
                        <Text as="h3" variant="headingSm">Trigger Sync</Text>
                        <Text as="p" variant="bodySm" tone="subdued">Force Data Update</Text>
                      </BlockStack>
                    </Box>
                  </a>
                </InlineGrid>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>

      </BlockStack>
    </Page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
