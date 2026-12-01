export type ConsigneeText = { name?: string; phone?: string; address1?: string; address2?: string; city?: string };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function consigneeParts(consignee: ConsigneeText) {
  const parts = [consignee.name, consignee.address1, consignee.address2]
    .flatMap((part) => (part ? [part, ...part.split(/[,;\n]/)] : []))
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter((part) => part.length >= 3);
  return [...new Set(parts)].sort((a, b) => b.length - a.length);
}

function maskConsignee(value: string, consignee: ConsigneeText) {
  let text = value;
  for (const part of consigneeParts(consignee)) {
    // Whitespace in the stored name or address may differ from the courier's echo.
    const pattern = part.split(" ").map(escape).join("\\s+");
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, "giu"), "[consignee]");
  }
  const digits = (consignee.phone ?? "").replace(/\D/g, "");
  if (digits.length >= 7) {
    // Match the last ten digits in any formatting (0300-1234567, +92 300 1234567, 92300...).
    const tail = digits.slice(-10).split("").join("[\\s().-]*");
    text = text.replace(new RegExp(`(?:(?:\\+\\s*)?(?:92|0)[\\s().-]*)?${tail}`, "g"), "[consignee]");
  }
  return text;
}

// Courier replies can echo consignee details. Before storing one, replace the consignee's name, address
// lines and phone (any formatting) with "[consignee]", then mask digit runs of five or more digits,
// allowing spaces and dashes inside (phones, CNICs), and keep it short. Order numbers stay readable.
export function storableCourierMessage(value: string, max = 240, consignee?: ConsigneeText) {
  const text = consignee ? maskConsignee(value, consignee) : value;
  return text.replace(/\d[\d\s-]{1,}\d/g, (run) => (run.replace(/\D/g, "").length >= 5 ? "***" : run))
    .replace(/\s+/g, " ").trim().slice(0, max);
}
