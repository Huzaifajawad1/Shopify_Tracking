import { translate, type Locale, type MessageVars } from "./locale";
import { catalogues, type MessageKey } from "./messages";

export * from "./locale";
export { catalogues, type MessageKey } from "./messages";

export type Translate = (key: MessageKey, vars?: MessageVars) => string;

/** `t(locale, key, vars)` for server code and tests. Components use `useI18n()`. */
export function t(locale: Locale, key: MessageKey, vars?: MessageVars) {
  return translate(catalogues, locale, key, vars);
}

export function translator(locale: Locale): Translate {
  return (key, vars) => t(locale, key, vars);
}
