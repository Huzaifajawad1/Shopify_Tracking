// Merges every message module into one catalogue per locale. Keys are `module.name`, for example `nav.orders`.
import type { Catalogue, Locale } from "../locale";
import type { MessageModule } from "../define";
import { common } from "./common";
import { setup } from "./setup";
import { home } from "./home";
import { orders } from "./orders";
import { shipments } from "./shipments";
import { dispatch } from "./dispatch";
import { riders } from "./riders";
import { labels } from "./labels";
import { khata } from "./khata";
import { expenses } from "./expenses";
import { settings } from "./settings";
import { pub } from "./public";
import { couriers } from "./couriers";

export const modules = { common, setup, home, orders, shipments, dispatch, riders, labels, khata, expenses, settings, pub, couriers } satisfies Record<string, MessageModule>;

function merge(locale: Locale): Catalogue {
  const merged: Record<string, string> = {};
  for (const [name, mod] of Object.entries(modules as Record<string, MessageModule>)) {
    for (const [key, value] of Object.entries(mod[locale])) merged[`${name}.${key}`] = value;
  }
  return merged;
}

export const catalogues: Record<Locale, Catalogue> = { en: merge("en"), ur: merge("ur"), roman: merge("roman") };

type Prefixed<N extends string, M> = { [K in keyof M & string]: `${N}.${K}` }[keyof M & string];
export type MessageKey = {
  [N in keyof typeof modules & string]: Prefixed<N, (typeof modules)[N]["en"]>;
}[keyof typeof modules & string];
