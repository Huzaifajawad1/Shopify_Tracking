import { useState } from "react";
import type { ActionFunctionArgs } from "@react-router/node";
import { Form, useActionData, useNavigation } from "react-router";
import {
    Page,
    Layout,
    Card,
    BlockStack,
    Text,
    TextField,
    Select,
    Button,
    Banner,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
    const { session } = await authenticate.admin(request);
    const formData = await request.formData();

    const courierName = formData.get("courierName") as string;
    const apiKey = formData.get("apiKey") as string;
    const apiSecret = formData.get("apiSecret") as string;

    if (!courierName || !apiKey) {
        return { error: "Courier Name and API Key are required." };
    }

    // In a real app, you should encrypt these before saving!
    await prisma.storeCredential.create({
        data: {
            shop: session.shop,
            courierName,
            apiKey,
            apiSecret,
        },
    });

    return { success: true };
};

export default function Couriers() {
    const actionData = useActionData<typeof action>();
    const navigation = useNavigation();
    const isLoading = navigation.state === "submitting";

    const [courier, setCourier] = useState("TCS");
    const [apiKey, setApiKey] = useState("");
    const [apiSecret, setApiSecret] = useState("");

    const courierOptions = [
        { label: "TCS", value: "TCS" },
        { label: "Leopard", value: "Leopard" },
        { label: "M&P", value: "M&P" },
    ];

    return (
        <Page>
            <TitleBar title="Courier Setup" />
            <BlockStack gap="500">
                <Layout>
                    <Layout.Section>
                        <Card>
                            <BlockStack gap="500">
                                <Text as="h2" variant="headingMd">
                                    Connect Your Courier
                                </Text>

                                {actionData?.success && (
                                    <Banner tone="success">Credentials saved successfully!</Banner>
                                )}
                                {actionData?.error && (
                                    <Banner tone="critical">{actionData.error}</Banner>
                                )}

                                <Form method="post">
                                    <BlockStack gap="400">
                                        <Select
                                            label="Select Courier"
                                            options={courierOptions}
                                            onChange={setCourier}
                                            value={courier}
                                            name="courierName"
                                        />
                                        <TextField
                                            label="API Key"
                                            value={apiKey}
                                            onChange={setApiKey}
                                            name="apiKey"
                                            autoComplete="off"
                                        />
                                        <TextField
                                            label="API Secret / Password"
                                            value={apiSecret}
                                            onChange={setApiSecret}
                                            name="apiSecret"
                                            type="password"
                                            autoComplete="off"
                                        />
                                        <Button submit loading={isLoading} variant="primary">
                                            Save Credentials
                                        </Button>
                                    </BlockStack>
                                </Form>
                            </BlockStack>
                        </Card>
                    </Layout.Section>
                </Layout>
            </BlockStack>
        </Page>
    );
}
