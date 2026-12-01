import { useEffect, useRef, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { BlockStack, Button, Card, Page, Text } from "@shopify/polaris";
import { Field } from "../components/logistics";
import "../components/logistics.css";
import { BarcodeScanner } from "../components/barcode-scanner";
import db from "../db.server";
import { useI18n } from "../i18n/react";
import { courierProvider } from "../services/couriers/providers";
import { scanReturnIn, type ReturnScanOutcome } from "../services/dispatch/returns-scan.server";
import { LogisticsInputError, pieceCount, textField } from "../services/logistics/inputs";
import { requireStore } from "../services/store-access.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await requireStore(request, "warehouse");
  return {
    accounts: await db.courierAccount.findMany({
      where: { shop: session.shop, status: "ACTIVE" }, select: { id: true, provider: true, label: true },
      orderBy: [{ provider: "asc" }, { label: "asc" }],
    }),
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session, actorId } = await requireStore(request, "warehouse");
  const form = await request.formData();
  try {
    const rawPieces = textField(form, "pieces");
    const outcome = await scanReturnIn(
      session.shop, actorId, textField(form, "accountId"), textField(form, "code"), rawPieces ? pieceCount(rawPieces) : undefined,
    );
    return { outcome };
  } catch (error) {
    if (error instanceof LogisticsInputError) return { outcome: { state: "error", message: error.message } satisfies ReturnScanOutcome };
    throw error;
  }
}

const colors = {
  received: { background: "#cdfee1", border: "#0c5132" },
  warn: { background: "#ffd79d", border: "#5e4200" },
  bad: { background: "#fed3d1", border: "#8e1f0b" },
} as const;

export default function ReturnsScan() {
  const { accounts } = useLoaderData<typeof loader>();
  const { t, integer } = useI18n();
  const fetcher = useFetcher<typeof action>();
  const input = useRef<HTMLInputElement>(null);
  const [received, setReceived] = useState<string[]>([]);
  const outcome = fetcher.data?.outcome;
  useEffect(() => {
    if (fetcher.state !== "idle") return;
    if (input.current) input.current.value = "";
    input.current?.focus();
    if (outcome?.state === "received" && outcome.trackingNumber) {
      const tracking = outcome.trackingNumber;
      setReceived((current) => (current.includes(tracking) ? current : [...current, tracking]));
    }
  }, [fetcher.state, outcome]);
  const tone = outcome ? colors[outcome.state === "received" ? "received" : outcome.state === "already_received" ? "warn" : "bad"] : null;
  return (
    <Page title={t("dispatch.returnsTitle")} subtitle={t("dispatch.returnsSubtitle")} backAction={{ content: t("dispatch.backDispatch"), url: "/app/dispatch" }}>
      <BlockStack gap="400">
        <Card>
          <fetcher.Form method="post">
            <BlockStack gap="300">
              <Field label={t("dispatch.courierAccount")}>
                <select name="accountId" defaultValue="" required>
                  <option value="">{t("dispatch.chooseAccount")}</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>{courierProvider(account.provider).name} · {account.label}</option>
                  ))}
                </select>
              </Field>
              <Field label={t("dispatch.returnsScanLabel")}>
                {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                <input ref={input} dir="ltr" name="code" autoFocus autoComplete="off" autoCapitalize="characters" maxLength={64} required />
              </Field>
              <BarcodeScanner label={t("dispatch.scanWithCamera")} onScan={(code) => {
                if (!input.current) return;
                input.current.value = code;
                input.current.form?.requestSubmit();
              }} />
              <Field label={t("dispatch.piecesLabel")}><input dir="ltr" name="pieces" inputMode="numeric" maxLength={3} /></Field>
              <div><Button submit variant="primary" disabled={fetcher.state !== "idle"}>{t("dispatch.receiveReturn")}</Button></div>
            </BlockStack>
          </fetcher.Form>
        </Card>
        <div aria-live="assertive" role="status">
          {tone && outcome ? (
            <div style={{ ...tone, borderStyle: "solid", borderWidth: 3, borderRadius: 8, padding: "1rem", fontSize: "1.5rem", fontWeight: 700 }}>
              <span dir="auto">{outcome.message}</span>
            </div>
          ) : null}
        </div>
        <Card><Text as="p" variant="headingMd">{t("dispatch.receivedCount", { n: integer(received.length) })}</Text></Card>
      </BlockStack>
    </Page>
  );
}
