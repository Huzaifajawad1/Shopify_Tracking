import type { Catalogue } from "./locale";

/**
 * Define one module's messages. `en` fixes the key set; `ur` and `roman` must provide exactly the same keys,
 * so a missing translation is a type error as well as a test failure.
 */
export function defineMessages<const E extends Record<string, string>>(
  en: E, ur: Record<keyof E, string>, roman: Record<keyof E, string>,
) {
  return { en, ur, roman } as { en: E; ur: Record<keyof E, string>; roman: Record<keyof E, string> };
}

export type MessageModule = { en: Catalogue; ur: Catalogue; roman: Catalogue };
