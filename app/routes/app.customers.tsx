import { useState } from "react";
import { useLoaderData, useActionData, Form, useSubmit, data } from "react-router";
import {
    Page,
    Layout,
    Card,
    BlockStack,
    TextField,
    Button,
    Text,
    InlineGrid,
    Badge,
    IndexTable,
    Box,
    Divider,
    Avatar,
    ExceptionList
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { SearchIcon, AlertCircleIcon, CheckCircleIcon, ClockIcon } from "@shopify/polaris-icons";
import prisma from "../db.server";
import { TrustScoreService } from "../services/trust-score.service";

export const loader = async ({ request }) => {
    const url = new URL(request.url);
    const phone = url.searchParams.get("phone");

    if (!phone) return { customer: null, orders: [] };

    const customer = await prisma.trustScore.findUnique({
        where: { phoneNumber: phone },
    });

    const orders = await prisma.orderLog.findMany({
        where: { customerPhone: phone },
        orderBy: { createdAt: "desc" },
        take: 10,
    });

    return { customer, orders };
};

export const action = async ({ request }) => {
    const formData = await request.formData();
    const phone = formData.get("phone");
    return { phone };
};

export default function Customers() {
    const { customer, orders } = useLoaderData();
    const [phone, setPhone] = useState("");
    const submit = useSubmit();

    const handleSearch = () => {
        submit({ phone }, { method: "get" });
    };

    const getRiskBadge = (level) => {
        switch (level) {
            case "low": return <Badge tone="success">Low Risk</Badge>;
            case "medium": return <Badge tone="warning">Medium Risk</Badge>;
            case "high": return <Badge tone="critical">High Risk</Badge>;
            default: return <Badge>Unknown</Badge>;
        }
    };

    return (
        <Page>
            <TitleBar title="Customer Lookup" />
            <BlockStack gap="800">

                {/* Search Section */}
                <Layout>
                    <Layout.Section>
                        <Card>
                            <BlockStack gap="400">
                                <Text as="h2" variant="headingMd">Find Customer</Text>
                                <InlineGrid columns={["twoThirds", "oneThird"]} gap="400">
                                    <TextField
                                        label="Phone Number"
                                        value={phone}
                                        onChange={setPhone}
                                        placeholder="+923001234567"
                                        autoComplete="tel"
                                        labelHidden
                                    />
                                    <Button variant="primary" icon={SearchIcon} onClick={handleSearch} fullWidth>
                                        Search
                                    </Button>
                                </InlineGrid>
                            </BlockStack>
                        </Card>
                    </Layout.Section>
                </Layout>

                {customer ? (
                    <Layout>
                        {/* Profile Card */}
                        <Layout.Section variant="oneThird">
                            <Card>
                                <BlockStack gap="400" align="center">
                                    <Avatar size="xl" name={customer.phoneNumber} />
                                    <BlockStack gap="200" align="center">
                                        <Text as="h2" variant="headingLg">{customer.phoneNumber}</Text>
                                        {getRiskBadge(customer.riskLevel)}
                                    </BlockStack>
                                    <Divider />
                                    <Box width="100%">
                                        <BlockStack gap="400">
                                            <InlineGrid columns={2}>
                                                <Text as="p" tone="subdued">Trust Score</Text>
                                                <Text as="p" fontWeight="bold" alignment="end">{customer.trustScore.toFixed(1)}</Text>
                                            </InlineGrid>
                                            <InlineGrid columns={2}>
                                                <Text as="p" tone="subdued">Total Orders</Text>
                                                <Text as="p" fontWeight="bold" alignment="end">{customer.totalOrders}</Text>
                                            </InlineGrid>
                                            <InlineGrid columns={2}>
                                                <Text as="p" tone="subdued">Delivered</Text>
                                                <Text as="p" fontWeight="bold" tone="success" alignment="end">{customer.deliveredOrders}</Text>
                                            </InlineGrid>
                                            <InlineGrid columns={2}>
                                                <Text as="p" tone="subdued">Refused</Text>
                                                <Text as="p" fontWeight="bold" tone="critical" alignment="end">{customer.refusedOrders}</Text>
                                            </InlineGrid>
                                        </BlockStack>
                                    </Box>
                                </BlockStack>
                            </Card>
                        </Layout.Section>

                        {/* Order History */}
                        <Layout.Section>
                            <Card>
                                <BlockStack gap="400">
                                    <Text as="h2" variant="headingMd">Recent Order History</Text>
                                    {orders.length > 0 ? (
                                        <IndexTable
                                            resourceName={{ singular: "order", plural: "orders" }}
                                            itemCount={orders.length}
                                            headings={[
                                                { title: "Order ID" },
                                                { title: "Courier" },
                                                { title: "Tracking" },
                                                { title: "Status" },
                                                { title: "Date" },
                                            ]}
                                            selectable={false}
                                        >
                                            {orders.map((order, index) => (
                                                <IndexTable.Row id={order.id} key={order.id} position={index}>
                                                    <IndexTable.Cell>
                                                        <Text fontWeight="bold" as="span">{order.shopifyOrderId}</Text>
                                                    </IndexTable.Cell>
                                                    <IndexTable.Cell>{order.courierName}</IndexTable.Cell>
                                                    <IndexTable.Cell>{order.trackingNumber}</IndexTable.Cell>
                                                    <IndexTable.Cell>
                                                        <Badge tone={order.status === 'DELIVERED' ? 'success' : order.status === 'REFUSED' ? 'critical' : 'info'}>
                                                            {order.status}
                                                        </Badge>
                                                    </IndexTable.Cell>
                                                    <IndexTable.Cell>
                                                        {new Date(order.createdAt).toLocaleDateString()}
                                                    </IndexTable.Cell>
                                                </IndexTable.Row>
                                            ))}
                                        </IndexTable>
                                    ) : (
                                        <Box padding="400">
                                            <Text as="p" tone="subdued" alignment="center">No recent orders found.</Text>
                                        </Box>
                                    )}
                                </BlockStack>
                            </Card>
                        </Layout.Section>
                    </Layout>
                ) : (
                    <Layout>
                        <Layout.Section>
                            <Box padding="800">
                                <BlockStack align="center" gap="400">
                                    <div style={{ opacity: 0.3 }}>
                                        <SearchIcon width={60} />
                                    </div>
                                    <Text as="p" variant="bodyLg" tone="subdued">
                                        Search for a customer by phone number to view their trust profile.
                                    </Text>
                                </BlockStack>
                            </Box>
                        </Layout.Section>
                    </Layout>
                )}

            </BlockStack>
        </Page>
    );
}
