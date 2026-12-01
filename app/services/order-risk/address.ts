import { canonicalCity } from "./cities";

export interface AddressInput {
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  province?: string | null;
  zip?: string | null;
}

export type AddressQuality = "GOOD" | "FAIR" | "POOR";

export interface AddressAssessment {
  score: number;
  quality: AddressQuality;
  reasons: string[];
  city: string | null;
}

const houseWords = /\b(house|hse|plot|flat|apartment|apt|shop|building|bldg|villa|room|office|floor|makan|ghar|h\s?no)\b/;
const areaWords =
  /\b(sector|sec|block|blk|phase|town|colony|society|scheme|mohalla|mohallah|muhalla|mahalla|mohalah|gali|street|st|road|rd|lane|avenue|chowk|chok|bazaar|bazar|market|gulshan|gulberg|johar|nazimabad|saddar|dha|defence|bahria|cantt|cantonment|city|park|garden|gardens|heights|residency|villas|housing|apartments|chak|village|goth|basti|pind|mauza|tehsil|gulistan|nagar|abad|wala|pura|bagh|ghat|tower|plaza|centre|center|complex|shahrah|khayaban|bypass|stop|adda|stand)\b|\b[a-z]{3,}(abad|pura|nagar|town|colony|bagh|wala|garh|pur)\b/;
const strongAreaWords =
  /\b(sector|sec|block|blk|phase|town|colony|society|scheme|mohalla|mohallah|muhalla|mahalla|gali|street|road|rd|lane|gulshan|gulberg|johar|nazimabad|saddar|dha|defence|bahria|cantt|housing|chak|village|goth|basti|nagar|bagh|khayaban|shahrah)\b|\b[a-z]{3,}(abad|pura|nagar|town|colony|bagh|wala|garh|pur)\b/;
const landmarkWords =
  /\b(near|nearby|opposite|opp|behind|beside|next to|infront|in front|samne|saamne|samnay|nazdeek|nazdik|qareeb|paas|pas|ke saath|masjid|mosque|jamia|madrasa|madrassa|school|college|hospital|petrol pump|pump|bank|shrine|darbar|chowk)\b/;
const poBox = /\b(p\.?\s?o\.?\s*box|post\s*(office\s*)?box|pobox|g\.?\s?p\.?\s?o)\b/;
const placeholderWords = /^(test|testing|abc|abcd|asdf|asdfgh|qwerty|xyz|na|n a|none|nil|address|unknown|fake|dummy|xxx|aaa|demo|sample)$/;

export const reasonLabels: Record<string, string> = {
  ADDRESS_TOO_SHORT: "Address is too short",
  ADDRESS_NO_HOUSE_NUMBER: "No house, plot or street number",
  ADDRESS_NO_AREA: "No area, sector, block or mohalla",
  CITY_MISSING: "City is missing",
  CITY_UNKNOWN: "City is not a recognised Pakistani city",
  ADDRESS_PO_BOX: "PO box instead of a deliverable address",
  ADDRESS_LANDMARK_ONLY: "Only a landmark was given",
  ADDRESS_GIBBERISH: "Address looks like placeholder text",
};

function clean(value: string | null | undefined) {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[.,;:()/\\|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function assessAddress(input: AddressInput): AddressAssessment {
  const text = clean([input.address1, input.address2].filter(Boolean).join(" "));
  const textWithoutCity = text;
  const city = canonicalCity(input.city);
  const reasons: string[] = [];
  let score = 100;
  const penalize = (code: string, points: number) => {
    reasons.push(code);
    score -= points;
  };

  const compact = text.replace(/[^a-z0-9؀-ۿ]/g, "");
  const words = text.split(" ").filter(Boolean);
  const gibberish =
    compact.length === 0 ||
    placeholderWords.test(text) ||
    (compact.length >= 3 && new Set(compact).size === 1) ||
    /(.)\1{4,}/.test(compact) ||
    /^(asdf|qwer|zxcv|abcd|test)/.test(compact);

  if (!text) {
    penalize("ADDRESS_TOO_SHORT", 45);
  } else if (gibberish) {
    penalize("ADDRESS_GIBBERISH", 50);
    if (compact.length < 15) penalize("ADDRESS_TOO_SHORT", 25);
  } else if (compact.length < 10 || words.length < 2) {
    penalize("ADDRESS_TOO_SHORT", 40);
  } else if (compact.length < 18 || words.length < 3) {
    penalize("ADDRESS_TOO_SHORT", 25);
  }

  const onlyPoBox = poBox.test(textWithoutCity);
  const hasNumber = /\d/.test(textWithoutCity);
  const hasHouse = hasNumber || houseWords.test(textWithoutCity);
  const hasArea = areaWords.test(textWithoutCity);
  const hasStrongArea = strongAreaWords.test(textWithoutCity);
  const hasLandmark = landmarkWords.test(textWithoutCity);

  if (onlyPoBox) penalize("ADDRESS_PO_BOX", 35);
  if (!hasHouse) penalize("ADDRESS_NO_HOUSE_NUMBER", 20);
  if (!hasArea) penalize("ADDRESS_NO_AREA", 20);
  if (hasLandmark && !hasNumber && !hasStrongArea && !onlyPoBox) penalize("ADDRESS_LANDMARK_ONLY", 25);

  if (!input.city || !input.city.trim()) penalize("CITY_MISSING", 25);
  else if (!city) penalize("CITY_UNKNOWN", 10);

  score = Math.max(0, Math.min(100, score));
  return { score, quality: score >= 70 ? "GOOD" : score >= 40 ? "FAIR" : "POOR", reasons, city };
}

const replacements: [RegExp, string][] = [
  [/\b(house|hse|ghar|makan)\s*(no|number|#)?\b/g, "h "],
  [/\bh\s?(no|#)\b/g, "h "],
  [/\b(street|gali|lane)\s*(no|number|#)?\b/g, "st "],
  [/\bblock\b|\bblk\b/g, "blk"],
  [/\bsector\b|\bsec\b/g, "sec"],
  [/\bphase\b/g, "ph"],
  [/\bflat\s*(no|number|#)?\b/g, "flat "],
  [/\b(mohalla|mohallah|muhalla|mahalla)\b/g, "moh"],
  [/\b(road)\b/g, "rd"],
  [/\b(no|number|near|opposite|opp|behind|beside)\b/g, ""],
];

/**
 * Normalized key used for duplicate-address matching, or null when the address is too thin to
 * compare safely (so that "near masjid" does not match everyone in the same city).
 */
export function addressMatchKey(input: AddressInput): string | null {
  let text = clean([input.address1, input.address2].filter(Boolean).join(" ")).replace(/[-#]/g, " ");
  for (const [pattern, replacement] of replacements) text = text.replace(pattern, replacement);
  text = text.replace(/\s+/g, " ").trim();
  const city = canonicalCity(input.city) ?? clean(input.city);
  if (text.replace(/[^a-z0-9]/g, "").length < 8 || !/\d/.test(text)) return null;
  return `${text}|${city.toLowerCase()}`;
}
