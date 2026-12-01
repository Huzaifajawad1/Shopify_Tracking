export const purchaseLineLimit = 20;

export function purchaseReference(value: FormDataEntryValue | null) {
  const reference = String(value ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._/-]{0,59}$/.test(reference)) {
    throw new Error("Enter a reference using up to 60 letters, numbers, dots, dashes, slashes, or underscores.");
  }
  return reference;
}

function units(value: FormDataEntryValue) {
  const text = String(value);
  const quantity = Number(text);
  if (!/^\d{1,6}$/.test(text) || quantity < 0 || quantity > 100_000) {
    throw new Error("Enter a whole number from 0 to 100,000 for each line.");
  }
  return quantity;
}

export function purchaseLines(form: FormData, receiving: boolean) {
  const ids = form.getAll("lineId").map((value) => String(value).trim());
  const quantities = form.getAll("quantity");
  if (!ids.length || ids.length > purchaseLineLimit || ids.length !== quantities.length
    || new Set(ids).size !== ids.length) {
    throw new Error("Choose up to 20 distinct purchase items.");
  }
  const lines = ids.flatMap((id, index) => {
    const valid = receiving
      ? /^[\w-]{1,120}$/.test(id)
      : id.startsWith("gid:") ? /^gid:\/\/shopify\/InventoryItem\/\d+$/.test(id) : id.length > 0 && id.length <= 120;
    if (!valid) throw new Error("Choose valid purchase items.");
    const raw = quantities[index];
    if (receiving && raw === "") return [];
    const quantity = units(raw);
    if (quantity > 0) return [{ id, quantity }];
    if (receiving) return [];
    throw new Error("Each purchase item needs at least one unit.");
  });
  if (!lines.length) throw new Error("Enter at least one received unit.");
  return lines;
}

export interface ReceiptCount {
  id: string;
  quantity: number;
}

export function applyReceiptCounts(
  lines: { id: string; ordered: number; received: number }[],
  receipt: ReceiptCount[],
) {
  const byId = new Map(receipt.map(({ id, quantity }) => [id, quantity]));
  if (byId.size !== receipt.length || receipt.some(({ id }) => !lines.some((line) => line.id === id))) {
    throw new Error("A receipt line does not belong to this purchase order.");
  }
  if (!receipt.length || receipt.some(({ quantity }) => !Number.isInteger(quantity) || quantity < 1)) {
    throw new Error("Enter at least one whole unit received.");
  }
  const next = lines.map((line) => {
    const received = line.received + (byId.get(line.id) ?? 0);
    if (received > line.ordered) throw new Error("The receipt exceeds the outstanding units for this purchase order.");
    return { ...line, received };
  });
  return {
    lines: next,
    status: next.every((line) => line.received === line.ordered) ? "RECEIVED" as const : "PARTIAL" as const,
  };
}
