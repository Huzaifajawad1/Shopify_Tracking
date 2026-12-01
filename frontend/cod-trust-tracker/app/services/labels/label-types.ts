export type LabelData = {
  shipmentId: string;
  courierName: string;
  trackingNumber: string;
  orderName: string;
  /** Integer minor units as a decimal string. */
  codMinor: string;
  currency: string;
  /** The order is fully paid in Shopify. A zero COD amount prints PREPAID only when this is true. */
  paid: boolean;
  pieces: number;
  weightGrams: number | null;
  shipper: { name: string; contactName: string; phone: string; address: string; city: string } | null;
  consignee: { name: string; phone: string; address: string; city: string } | null;
  /** Shopify returned no order for this shipment while access itself worked. */
  consigneeMissing: boolean;
  lines: { title: string; quantity: number }[];
  note: string;
};
