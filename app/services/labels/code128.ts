// Code 128 subset B, pure TypeScript. Each entry is the bar/space widths (bar first) of one symbol.
const patterns = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
] as const;

export const CODE128_START_B = 104;
export const CODE128_STOP = 106;
export const code128Patterns = patterns;
export const CODE128_MAX_LENGTH = 48;

export class BarcodeInputError extends Error {}

/** Symbol values for a subset B message: start, data, checksum, stop. */
export function code128BValues(text: string) {
  if (!text || text.length > CODE128_MAX_LENGTH) {
    throw new BarcodeInputError(`Barcode text must be 1 to ${CODE128_MAX_LENGTH} characters.`);
  }
  const values: number[] = [CODE128_START_B];
  let sum = CODE128_START_B;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 32 || code > 126) throw new BarcodeInputError("Barcode text must be printable ASCII.");
    const value = code - 32;
    values.push(value);
    sum += value * (index + 1);
  }
  const checksum = sum % 103;
  values.push(checksum, CODE128_STOP);
  return { values, checksum };
}

/** Bars as [x, width] pairs in modules, including a quiet zone on each side. */
export function code128Bars(text: string, quietModules = 10) {
  const { values } = code128BValues(text);
  const bars: [number, number][] = [];
  let x = quietModules;
  for (const value of values) {
    const widths = patterns[value];
    for (let i = 0; i < widths.length; i++) {
      const width = Number(widths[i]);
      if (i % 2 === 0) bars.push([x, width]);
      x += width;
    }
  }
  return { bars, modules: x + quietModules };
}

/** A self-contained SVG string. It contains only numbers and fixed attribute names. */
export function code128Svg(text: string, options: { height?: number; moduleWidth?: number } = {}) {
  const height = Math.max(10, Math.min(400, Math.round(options.height ?? 60)));
  const moduleWidth = Math.max(0.5, Math.min(6, options.moduleWidth ?? 2));
  const { bars, modules } = code128Bars(text);
  const path = bars.map(([x, width]) => `M${x} 0h${width}v${height}h-${width}z`).join("");
  const width = Math.round(modules * moduleWidth * 100) / 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${modules} ${height}" width="${width}" height="${height}" preserveAspectRatio="none" shape-rendering="crispEdges" role="img"><path fill="#000" d="${path}"/></svg>`;
}
