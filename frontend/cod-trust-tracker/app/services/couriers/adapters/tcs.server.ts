import { CourierHttp, CourierRequestError, asRecord, cleanReference } from "../http.server";
import { normalizeApiBaseUrl } from "../providers";
import type { CourierConnector, CourierPaymentResult, CourierSettings } from "../types";

// SECONDARY evidence only. TCS issues its COD API User Guide privately; these routes come from an
// open-source connector written against that guide. Verify on the merchant's UAT/production account.
// Not implemented because the research lacks concrete response fields: book (the CN field name was
// not captured), cancel (reply shape unknown), track (inner checkpoint keys unknown), cities.
const provider = "TCS";
const tokenTtlMs = 30 * 60_000;

type Tokens = { bearer: string; ecom: string; at: number };

function tokenValue(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= 4096 ? value.trim() : null;
}

export class TcsConnector implements CourierConnector {
  readonly provider = "TCS" as const;
  private readonly http: CourierHttp;
  private tokens?: Tokens;

  constructor(
    private readonly credentials: Record<string, string>, request: typeof fetch = fetch, settings: CourierSettings = {},
  ) {
    const base = normalizeApiBaseUrl("TCS", settings.apiBaseUrl);
    if (!base.ok) throw new CourierRequestError(`The saved TCS API address is not allowed. ${base.error}`);
    this.http = new CourierHttp(provider, base.url, request);
  }

  private field(key: string) {
    const value = this.credentials[key]?.trim();
    if (!value) throw new CourierRequestError("The TCS credentials are incomplete. Replace them on the courier page.");
    return value;
  }

  private async bearerToken() {
    const direct = this.credentials.bearerToken?.trim();
    if (direct) return direct;
    const query = new URLSearchParams({ clientid: this.field("clientId"), clientsecret: this.field("clientSecret") });
    const payload = asRecord(await this.http.json({ path: `auth/api/auth?${query}` }), provider);
    const token = tokenValue(asRecord(payload.result, provider).accessToken);
    if (!token) throw new CourierRequestError("TCS did not issue a bearer token. Check the client ID and secret.");
    return token;
  }

  private async login(): Promise<Tokens> {
    const bearer = await this.bearerToken();
    const query = new URLSearchParams({ username: this.field("username"), password: this.field("password") });
    const payload = asRecord(await this.http.json({
      path: `ecom/api/authentication/token?${query}`, headers: { authorization: `Bearer ${bearer}` },
    }), provider);
    const ecom = tokenValue(payload.accesstoken);
    if (!ecom) throw new CourierRequestError("TCS did not issue an eCom access token. Check the eCom username and password.");
    this.tokens = { bearer, ecom, at: Date.now() };
    return this.tokens;
  }

  /** Runs a call with both token layers, refreshing once when TCS rejects a cached token. */
  private async withTokens<T>(run: (tokens: Tokens) => Promise<T>): Promise<T> {
    const cached = this.tokens && Date.now() - this.tokens.at < tokenTtlMs ? this.tokens : undefined;
    try {
      return await run(cached ?? await this.login());
    } catch (error) {
      if (!cached || !(error instanceof CourierRequestError) || error.ambiguous
        || !error.message.includes("did not authorize")) throw error;
      this.tokens = undefined;
      return run(await this.login());
    }
  }

  async checkConnection() {
    this.tokens = undefined;
    await this.login();
  }

  async paymentStatus(trackingNumber: string): Promise<CourierPaymentResult> {
    const payload = await this.withTokens(({ bearer, ecom }) => {
      const query = new URLSearchParams({ customerno: this.field("customerNo"), cnno: trackingNumber, accesstoken: ecom });
      return this.http.json({ path: `ecom/api/Payment/status?${query}`, headers: { authorization: `Bearer ${bearer}` } });
    });
    const rows = asRecord(payload, provider).detail;
    if (!Array.isArray(rows)) throw new CourierRequestError("TCS did not return payment details.");
    if (rows.length === 0) return { settledByProvider: false, settlementDate: null, upfrontReference: null, reserveReference: null };
    const row = asRecord(rows[0], provider);
    // Keys are space-separated in the TCS payment rows.
    if (cleanReference(row["cn by courier"])?.toUpperCase() !== trackingNumber.toUpperCase()) {
      throw new CourierRequestError("TCS returned a different consignment number.");
    }
    const flag = cleanReference(row["payment status"])?.toUpperCase();
    if (flag !== "Y" && flag !== "N") throw new CourierRequestError("TCS did not return a valid payment flag.");
    return {
      settledByProvider: flag === "Y",
      settlementDate: flag === "Y" ? cleanReference(row["payment date"]) : null,
      upfrontReference: null,
      reserveReference: null,
    };
  }

  async label(trackingNumbers: string[]): Promise<Uint8Array<ArrayBuffer>> {
    if (trackingNumbers.length !== 1) throw new CourierRequestError("TCS labels are fetched one parcel at a time.");
    return this.withTokens(({ bearer, ecom }) => {
      const query = new URLSearchParams({ consignmentno: trackingNumbers[0], shipperdetail: "true", accesstoken: ecom });
      return this.http.pdf({ path: `ecom/api/print/label?${query}`, headers: { authorization: `Bearer ${bearer}` } });
    });
  }
}
