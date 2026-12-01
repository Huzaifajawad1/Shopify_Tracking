const offsets = new Map<string, number>();

/**
 * Orders shop ids deterministically (sorted), then starts one position further along on every call for the same key,
 * so a shop that always fails or always comes first cannot starve the shops behind it across worker passes.
 */
export function rotateShops<T>(key: string, items: T[], shopOf: (item: T) => string): T[] {
  const sorted = [...items].sort((a, b) => (shopOf(a) < shopOf(b) ? -1 : shopOf(a) > shopOf(b) ? 1 : 0));
  if (!sorted.length) return sorted;
  const start = (offsets.get(key) ?? 0) % sorted.length;
  offsets.set(key, start + 1);
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}

/** Logs only the error class: messages can hold database, courier or customer text. */
export function logShopFailure(task: string, error: unknown) {
  console.error(`${task} failed for one shop. error=${error instanceof Error ? error.name : "UnknownError"}`);
}
