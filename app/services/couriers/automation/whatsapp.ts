/** Normalize a Pakistani mobile number to wa.me digits, or null when it does not look valid. */
export function whatsappDigits(input: string): string | null {
  let digits = input.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = `92${digits.slice(1)}`;
  if (/^92\d{10}$/.test(digits)) return digits;
  if (/^(?!92)\d{8,14}$/.test(digits) && input.trim().startsWith("+")) return digits;
  return null;
}

/** Build a wa.me link. The number is typed by staff in the browser and never stored. */
export function whatsappUrl(phone: string, text: string): string | null {
  const digits = whatsappDigits(phone);
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : null;
}

export function trackingMessage(input: { orderName: string; courierName: string; trackingNumber: string; link: string }) {
  return [
    `Assalam o Alaikum! Your order ${input.orderName} has been booked with ${input.courierName}.`,
    `Tracking number: ${input.trackingNumber}`,
    `Track your parcel: ${input.link}`,
  ].join("\n");
}
