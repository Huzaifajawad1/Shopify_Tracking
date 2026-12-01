import type { ShipmentStatus } from "../logistics/shipment-status";
import type { CourierProvider } from "./providers";

export type CourierProviderId = CourierProvider;
export type CourierCapability = "book" | "cancel" | "track" | "label" | "cities" | "loadsheet" | "payments";

export type CourierCity = { code?: string; name: string };

export type CourierShipper = {
  businessName: string;
  contactName: string;
  contactPhone: string;
  pickupAddress: string;
  originCity: string;
};

/** Buyer details live only in memory for the duration of one booking call. Never persist them. */
export type CourierConsignee = {
  name: string;
  phone: string;
  address1: string;
  address2: string;
  city: string;
  province?: string;
};

export type CourierBookingRequest = {
  /** Shopify order name, for example "#1001". */
  orderReference: string;
  idempotencyKey: string;
  consignee: CourierConsignee;
  destinationCity: { code?: string; name: string };
  /** Cash to collect, in minor units (paisa for PKR). 0n means prepaid. */
  codMinor: bigint;
  currency: string;
  pieces: number;
  weightGrams: number;
  productDescription: string;
  specialInstructions: string;
  shipper: CourierShipper;
  serviceType: string;
};

export type CourierBookingResult = {
  trackingNumber: string;
  courierReference?: string;
  labelAvailable: boolean;
};

export type CourierTrackingEvent = {
  status?: ShipmentStatus;
  rawStatus: string;
  occurredAt: Date;
  location?: string;
  /** Stable per courier event, used for idempotent recording. */
  reference: string;
};

export type CourierTrackingResult = {
  status?: ShipmentStatus;
  rawStatus: string | null;
  events?: CourierTrackingEvent[];
};

export type CourierPaymentResult = {
  settledByProvider: boolean;
  settlementDate: string | null;
  upfrontReference: string | null;
  reserveReference: string | null;
};

export type CourierLoadsheetResult = { reference?: string; pdf: Uint8Array<ArrayBuffer> };

export interface CourierConnector {
  readonly provider: CourierProviderId;
  checkConnection(): Promise<void>;
  cities?(): Promise<CourierCity[]>;
  book?(request: CourierBookingRequest): Promise<CourierBookingResult>;
  cancel?(trackingNumber: string): Promise<void>;
  track?(trackingNumber: string): Promise<CourierTrackingResult>;
  trackMany?(trackingNumbers: string[]): Promise<Map<string, CourierTrackingResult>>;
  label?(trackingNumbers: string[]): Promise<Uint8Array<ArrayBuffer>>;
  loadsheet?(trackingNumbers: string[]): Promise<CourierLoadsheetResult>;
  paymentStatus?(trackingNumber: string): Promise<CourierPaymentResult>;
  /**
   * Looks for a booking the courier already holds for our order reference, so an unclear booking is never repeated.
   * Returns null only when the courier answered clearly that none exists. Throws when the answer is unclear.
   */
  findBookingByReference?(orderReference: string): Promise<{ trackingNumber: string } | null>;
}

/** Non-secret account settings stored in CourierAccount.settings. */
export type CourierSettings = {
  originCity?: string;
  serviceType?: string;
  defaultWeightGrams?: number;
  shipperProfileId?: string;
  /** TCS and Trax only: an allow-listed API address (test environment). Blank or absent means production. */
  apiBaseUrl?: string;
  autoFulfill?: boolean;
};
