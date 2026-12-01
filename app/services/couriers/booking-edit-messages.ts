import { orderTagScope } from "./scopes";

/** Client-safe text shared by the booking edit service and its route. */
export const writeOrdersMessage =
  `Changing the buyer's name, phone or address needs the Shopify "${orderTagScope}" permission. Grant it with the button on this page, then save again.`;
