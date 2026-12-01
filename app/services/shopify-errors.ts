/**
 * Classifies Shopify Admin API failures without ever returning buyer data or Shopify's message text.
 *
 * Two shapes reach callers:
 * - `admin.graphql` from `@shopify/shopify-app-react-router` THROWS `GraphqlQueryError` when Shopify answers
 *   200 with GraphQL errors (for example ACCESS_DENIED for protected customer data). Its `body` is
 *   `{ errors: { networkStatusCode, message, graphQLErrors: [{ message, extensions: { code } }] } }`.
 *   HTTP failures throw `HttpResponseError` (`response.code`) and 429 throws `HttpThrottlingError`.
 * - A bare fetch-style client returns a `Response` whose JSON body has `errors: [{ message, extensions }]`.
 * Both shapes are handled by duck typing so this module needs no Shopify imports.
 */
export type ShopifyErrorClass = "permission" | "throttled" | "temporary";

export const protectedDataMessage =
  "Shopify has not granted this app access to customer phone and address yet (protected customer data).";

type GraphqlErrorLike = { message?: unknown; extensions?: { code?: unknown } | null };

const permissionMessage = /access denied|not approved|not authori[sz]ed|permission|protected customer|required access|access scope|missing.*scope/i;
const safeCode = /^[A-Z][A-Z0-9_]{1,39}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** GraphQL error entries from either a thrown client error body or a returned JSON body. */
export function graphqlErrorEntries(source: unknown): GraphqlErrorLike[] {
  if (!isRecord(source)) return [];
  const container = isRecord(source.body) ? source.body : source;
  const errors = container.errors;
  const list = Array.isArray(errors) ? errors : isRecord(errors) && Array.isArray(errors.graphQLErrors) ? errors.graphQLErrors : [];
  return list.filter(isRecord) as GraphqlErrorLike[];
}

/** Error codes only (for example ACCESS_DENIED). Never messages. Deduplicated and shape-checked. */
export function shopifyErrorCodes(error: unknown): string[] {
  if (isRecord(error) && Array.isArray(error.codes)) {
    return [...new Set(error.codes.filter((code): code is string => typeof code === "string" && safeCode.test(code)))].slice(0, 5);
  }
  const codes = graphqlErrorEntries(error)
    .map((entry) => entry.extensions?.code)
    .filter((code): code is string => typeof code === "string" && safeCode.test(code));
  if (isRecord(error) && isRecord(error.response) && typeof error.response.code === "number") codes.push(`HTTP_${error.response.code}`);
  return [...new Set(codes)].slice(0, 5);
}

function httpStatus(error: unknown): number | null {
  if (!isRecord(error)) return null;
  if (typeof error.status === "number") return error.status;
  const response = error.response;
  if (isRecord(response)) {
    if (typeof response.code === "number") return response.code;
    // A thrown GraphqlQueryError carries the fetch Response (status 200), so only trust 401/403/429 here.
    if (typeof response.status === "number" && [401, 403, 429].includes(response.status)) return response.status;
  }
  return null;
}

/** Classifies GraphQL error entries from a returned body. */
export function classifyGraphqlErrors(entries: GraphqlErrorLike[]): ShopifyErrorClass {
  if (entries.some((entry) => entry.extensions?.code === "ACCESS_DENIED"
    || (typeof entry.message === "string" && permissionMessage.test(entry.message)))) return "permission";
  if (entries.some((entry) => entry.extensions?.code === "THROTTLED")) return "throttled";
  return "temporary";
}

export function classifyShopifyError(error: unknown): ShopifyErrorClass {
  if (isRecord(error) && (error.kind === "permission" || error.kind === "throttled" || error.kind === "temporary")
    && error.name === "ShopifyRequestError") return error.kind;
  const status = httpStatus(error);
  if (status === 401 || status === 403) return "permission";
  if (status === 429) return "throttled";
  const entries = graphqlErrorEntries(error);
  if (entries.length) return classifyGraphqlErrors(entries);
  if (isRecord(error) && error.name === "GraphqlQueryError" && typeof error.message === "string" && permissionMessage.test(error.message)) {
    return "permission";
  }
  return "temporary";
}

/** Thrown by `adminGraphql` for returned (not thrown) refusals, so callers classify one way. */
export class ShopifyRequestError extends Error {
  readonly kind: ShopifyErrorClass;
  readonly codes: string[];
  constructor(message: string, kind: ShopifyErrorClass, codes: string[]) {
    super(message);
    this.name = "ShopifyRequestError";
    this.kind = kind;
    this.codes = codes;
  }
}

export const isPermissionError = (error: unknown) => classifyShopifyError(error) === "permission";

/** Logs the classification and error codes only. Never Shopify's message text, which can echo field names or data. */
export function logShopifyFailure(context: string, error: unknown, extra: Record<string, string> = {}) {
  console.error(context, { ...extra, classification: classifyShopifyError(error), codes: shopifyErrorCodes(error) });
}
