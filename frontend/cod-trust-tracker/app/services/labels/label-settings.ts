export const labelFormats = ["A4_4UP", "A4_2UP", "A4_1UP", "THERMAL_4X6", "THERMAL_4X4"] as const;
export type LabelFormat = (typeof labelFormats)[number];

export const labelFormatNames: Record<LabelFormat, string> = {
  A4_4UP: "A4 sheet, 4 labels",
  A4_2UP: "A4 sheet, 2 labels",
  A4_1UP: "A4 sheet, 1 label",
  THERMAL_4X6: "Thermal 4 x 6 inch",
  THERMAL_4X4: "Thermal 4 x 4 inch",
};

export const maxLabelIds = 200;
export const maxFooterLength = 140;

export type LabelSettingsValues = {
  format: LabelFormat;
  showLogo: boolean;
  logoUrl: string;
  showProductList: boolean;
  showOrderNote: boolean;
  showCodBig: boolean;
  showShipperPhone: boolean;
  footerText: string;
  /** Set by the server when the shop uploaded a logo. It wins over the address. */
  logoDataUri?: string;
};

export const defaultLabelSettings: LabelSettingsValues = {
  format: "A4_4UP", showLogo: false, logoUrl: "", showProductList: true,
  showOrderNote: false, showCodBig: true, showShipperPhone: true, footerText: "",
};

export class LabelInputError extends Error {}

export function isLabelFormat(value: string): value is LabelFormat {
  return (labelFormats as readonly string[]).includes(value);
}

export function validateLogoUrl(value: string) {
  const text = value.trim();
  if (!text) return "";
  if (text.length > 500) throw new LabelInputError("Use a logo address of at most 500 characters.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new LabelInputError("Enter a valid https:// logo address.");
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) {
    throw new LabelInputError("The logo address must start with https:// and must not contain a login.");
  }
  return url.toString();
}

export function validateLabelSettings(input: LabelSettingsValues, hasUploadedLogo = false): LabelSettingsValues {
  if (!isLabelFormat(input.format)) throw new LabelInputError("Choose a label format.");
  const footerText = input.footerText.trim();
  if (footerText.length > maxFooterLength) throw new LabelInputError(`Use footer text of at most ${maxFooterLength} characters.`);
  const logoUrl = validateLogoUrl(input.logoUrl);
  if (input.showLogo && !logoUrl && !hasUploadedLogo) throw new LabelInputError("Upload a logo, enter a logo address or turn the logo off.");
  const { logoDataUri: _ignored, ...rest } = input;
  void _ignored;
  return { ...rest, logoUrl, footerText };
}

/** @page rule for the format. Sizes follow the physical paper. */
export function pageCss(format: LabelFormat) {
  switch (format) {
    case "THERMAL_4X6": return "@page { size: 4in 6in; margin: 0; }";
    case "THERMAL_4X4": return "@page { size: 4in 4in; margin: 0; }";
    default: return "@page { size: A4 portrait; margin: 0; }";
  }
}

/** Labels that fit on one sheet, used by the print layout class. */
export function labelsPerPage(format: LabelFormat) {
  return { A4_4UP: 4, A4_2UP: 2, A4_1UP: 1, THERMAL_4X6: 1, THERMAL_4X4: 1 }[format];
}

export function parseLabelIds(raw: string | null) {
  const ids = [...new Set((raw ?? "").split(",").map((id) => id.trim()).filter(Boolean))];
  if (!ids.length) throw new LabelInputError("Choose at least one shipment to print.");
  if (ids.length > maxLabelIds) throw new LabelInputError(`Print at most ${maxLabelIds} labels at a time.`);
  if (ids.some((id) => !/^[A-Za-z0-9_-]{1,64}$/.test(id))) throw new LabelInputError("Choose shipments from this store.");
  return ids;
}

export function formatWeightKg(grams: number | null | undefined) {
  if (!grams || !Number.isFinite(grams) || grams <= 0) return "";
  return `${Number((grams / 1000).toFixed(3))} kg`;
}
