import { useState } from "react";
import { Button, InlineStack, Text } from "@shopify/polaris";

export function PrivateDownload({ url, filename, label }: { url: string; filename: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function download() {
    setBusy(true);
    setFailed(false);
    try {
      // Embedded App Bridge adds the current Shopify session token to this request.
      const response = await fetch(url);
      if (!response.ok || !response.headers.get("content-disposition")?.startsWith("attachment")) throw new Error();
      const objectUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return <InlineStack gap="200" blockAlign="center">
    <Button onClick={download} loading={busy}>{label}</Button>
    {failed ? <Text as="span" tone="critical">Download unavailable. Try again.</Text> : null}
  </InlineStack>;
}
