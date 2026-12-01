import { LabelInputError } from "./label-settings";

export const maxLogoBytes = 200 * 1024;
export const maxLogoPixels = 1000;

export type CleanLogo = { contentType: "image/png" | "image/jpeg"; width: number; height: number; bytes: Uint8Array };

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Chunks needed to render. Everything else (text, EXIF, ICC, time, ancillary extensions) is dropped.
const keptPngChunks = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

function checkSize(width: number, height: number) {
  if (width < 1 || height < 1 || width > maxLogoPixels || height > maxLogoPixels) {
    throw new LabelInputError(`The logo must be at most ${maxLogoPixels} x ${maxLogoPixels} pixels.`);
  }
}

function cleanPng(input: Uint8Array): CleanLogo {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const kept: Uint8Array[] = [input.subarray(0, 8)];
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIdat = false;
  let sawEnd = false;
  while (offset + 12 <= input.length && !sawEnd) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...input.subarray(offset + 4, offset + 8));
    const end = offset + 12 + length;
    if (end > input.length) throw new LabelInputError("The logo file is damaged.");
    if (offset === 8) {
      if (type !== "IHDR" || length !== 13) throw new LabelInputError("The logo file is damaged.");
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      checkSize(width, height);
    }
    if (type === "acTL" || type === "fcTL" || type === "fdAT") throw new LabelInputError("Animated logos are not supported. Upload a still PNG.");
    if (keptPngChunks.has(type)) kept.push(input.subarray(offset, end));
    if (type === "IDAT") sawIdat = true;
    if (type === "IEND") sawEnd = true;
    offset = end;
  }
  if (!width || !sawIdat || !sawEnd) throw new LabelInputError("The logo file is damaged.");
  return { contentType: "image/png", width, height, bytes: concat(kept) };
}

function cleanJpeg(input: Uint8Array): CleanLogo {
  const kept: Uint8Array[] = [input.subarray(0, 2)];
  let offset = 2;
  let width = 0;
  let height = 0;
  while (offset + 4 <= input.length) {
    if (input[offset] !== 0xff) throw new LabelInputError("The logo file is damaged.");
    const marker = input[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    const length = (input[offset + 2] << 8) | input[offset + 3];
    const end = offset + 2 + length;
    if (length < 2 || end > input.length) throw new LabelInputError("The logo file is damaged.");
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      if (length < 8) throw new LabelInputError("The logo file is damaged.");
      height = (input[offset + 5] << 8) | input[offset + 6];
      width = (input[offset + 7] << 8) | input[offset + 8];
      checkSize(width, height);
    }
    if (marker === 0xda) {
      // Start of scan: the entropy-coded data and the rest of the file are copied unchanged.
      if (!width) throw new LabelInputError("The logo file is damaged.");
      kept.push(input.subarray(offset));
      if (input[input.length - 2] !== 0xff || input[input.length - 1] !== 0xd9) throw new LabelInputError("The logo file is damaged.");
      return { contentType: "image/jpeg", width, height, bytes: concat(kept) };
    }
    // Drop application (EXIF, ICC, XMP) and comment segments.
    const metadata = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
    if (!metadata) kept.push(input.subarray(offset, end));
    offset = end;
  }
  throw new LabelInputError("The logo file is damaged.");
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** Check magic bytes, size and pixel dimensions, and strip metadata. SVG and everything else is rejected. */
export function cleanLogoImage(input: Uint8Array): CleanLogo {
  if (input.length === 0) throw new LabelInputError("Choose a logo file.");
  if (input.length > maxLogoBytes) throw new LabelInputError("The logo must be 200 KB or smaller.");
  let result: CleanLogo;
  if (pngSignature.every((byte, index) => input[index] === byte)) result = cleanPng(input);
  else if (input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) result = cleanJpeg(input);
  else {
    const head = new TextDecoder().decode(input.subarray(0, 512)).toLowerCase();
    if (head.includes("<svg") || head.includes("<?xml")) throw new LabelInputError("SVG logos are not accepted because they can carry scripts. Upload a PNG or JPEG.");
    throw new LabelInputError("The logo must be a PNG or JPEG image.");
  }
  return result;
}

export function logoDataUri(contentType: string, bytes: Uint8Array) {
  return `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`;
}
