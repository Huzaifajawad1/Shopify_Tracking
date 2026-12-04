import { courierProvider, normalizeApiBaseUrl, type CourierProvider } from "./providers";

const defaultTimeoutMs = 12_000;
const defaultJsonLimit = 512_000;
const defaultPdfLimit = 8_000_000;

/**
 * `ambiguous` is true when the courier may have processed the request even though the call
 * failed (timeout, network loss, 5xx, unreadable reply). Booking must not retry those.
 */
export class CourierRequestError extends Error {
  readonly ambiguous: boolean;
  /** HTTP status when the courier answered with one of the classified codes (401, 403, 404), otherwise null. */
  readonly status: number | null;
  constructor(message: string, options: { ambiguous?: boolean; status?: number } = {}) {
    super(message);
    this.ambiguous = options.ambiguous ?? false;
    this.status = options.status ?? null;
  }
}

export function courierApiBase(provider: CourierProvider, input: string | undefined) {
  const base = normalizeApiBaseUrl(provider, input);
  if (!base.ok) throw new CourierRequestError(`The saved ${courierProvider(provider).name} API address is not allowed. ${base.error}`);
  return base.url;
}

export function asRecord(value: unknown, provider: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CourierRequestError(`${provider} returned an unexpected response.`, { ambiguous: true });
  }
  return value as Record<string, unknown>;
}

export function cleanReference(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" && value.trim().length <= 120 ? value.trim() || null : null;
}

export async function responseBytes(response: Response, limit: number, provider: string) {
  if (!response.body) throw new CourierRequestError(`${provider} returned an empty response.`, { ambiguous: true });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new CourierRequestError(`${provider} returned a response above the supported size.`, { ambiguous: true });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export type CourierHttpRequest = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  /** Relative to the base URL. Never build this from unvalidated buyer input without encoding it. */
  path: string;
  headers?: Record<string, string>;
  /** Serialized as JSON. */
  json?: unknown;
  accept?: string;
  limit?: number;
  timeoutMs?: number;
};

/**
 * One hardened HTTP client per provider. It sends fixed relative paths to a fixed base URL,
 * refuses redirects, applies a timeout and size limit, and builds messages that name the
 * provider but never include request headers, bodies, credentials or response bodies.
 */
export class CourierHttp {
  private readonly base: URL;

  constructor(
    private readonly provider: string,
    baseUrl: string,
    private readonly request: typeof fetch = fetch,
    private readonly defaultHeaders: Record<string, string> = {},
  ) {
    this.base = new URL(baseUrl);
  }

  private resolve(path: string) {
    const url = new URL(path, this.base);
    if (url.origin !== this.base.origin || !url.pathname.startsWith(this.base.pathname)) {
      throw new CourierRequestError(`${this.provider} request was blocked because it left the courier API.`);
    }
    return url;
  }

  async bytes(options: CourierHttpRequest) {
    const accept = options.accept ?? "application/json";
    const hasBody = options.json !== undefined;
    try {
      const response = await this.request(this.resolve(options.path), {
        method: options.method ?? (hasBody ? "POST" : "GET"),
        headers: {
          ...this.defaultHeaders, ...options.headers, accept,
          ...(hasBody ? { "content-type": "application/json" } : {}),
        },
        ...(hasBody ? { body: JSON.stringify(options.json) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? defaultTimeoutMs),
      });
      if (response.status === 401 || response.status === 403) {
        throw new CourierRequestError(`${this.provider} did not authorize this merchant account.`, { status: response.status });
      }
      if (response.status === 404) {
        throw new CourierRequestError(`${this.provider} could not find this record for the merchant account.`, { status: 404 });
      }
      if (response.status === 429) {
        throw new CourierRequestError(`${this.provider} is rate limiting requests. Try again later.`);
      }
      if (!response.ok) {
        throw new CourierRequestError(`${this.provider} could not complete the request. Try again later.`, {
          ambiguous: response.status >= 500 || [408, 409, 425].includes(response.status),
        });
      }
      return await responseBytes(response, options.limit ?? defaultJsonLimit, this.provider);
    } catch (error) {
      if (error instanceof CourierRequestError) throw error;
      throw new CourierRequestError(`${this.provider} is unreachable. Check the connection and try again.`, { ambiguous: true });
    }
  }

  async json(options: CourierHttpRequest): Promise<unknown> {
    const bytes = await this.bytes({ ...options, accept: "application/json" });
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new CourierRequestError(`${this.provider} returned an unreadable response.`, { ambiguous: true });
    }
  }

  async pdf(options: CourierHttpRequest): Promise<Uint8Array<ArrayBuffer>> {
    const bytes = await this.bytes({ ...options, accept: "application/pdf", limit: options.limit ?? defaultPdfLimit });
    if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new CourierRequestError(`${this.provider} did not return a PDF label. Download it in the courier portal.`);
    }
    return Uint8Array.from(bytes);
  }
}
