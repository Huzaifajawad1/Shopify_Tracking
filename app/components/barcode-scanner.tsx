import { useCallback, useEffect, useRef, useState } from "react";
import { acceptScan, barcodeFormats, cameraErrorMessage, cameraFallbackText } from "../services/barcodes";
import type { BarcodeLookup, VariantHit } from "../services/barcodes";

type Detector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };
type DetectorCtor = { new (options: { formats: string[] }): Detector };

export type LookupResult = BarcodeLookup | { status: "error"; message: string };

/** Look a code up in this store. Uses the App Bridge session token that the embedded fetch carries. */
export async function lookupProductCode(code: string): Promise<LookupResult> {
  try {
    const response = await fetch(`/app/barcodes/lookup?code=${encodeURIComponent(code)}`, { headers: { Accept: "application/json" } });
    return (await response.json()) as LookupResult;
  } catch {
    return { status: "error", message: "Could not reach the app to look up this code. Try again." };
  }
}

function cameraBlockedByPolicy() {
  if (typeof document === "undefined") return false;
  const policy = (document as unknown as { permissionsPolicy?: { allowsFeature(name: string): boolean };
    featurePolicy?: { allowsFeature(name: string): boolean } }).permissionsPolicy
    ?? (document as unknown as { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy;
  try {
    return policy ? !policy.allowsFeature("camera") : false;
  } catch {
    return false;
  }
}

/**
 * Camera scanning on an explicit tap using the browser BarcodeDetector. The text input next to it keeps working
 * with keyboard-wedge scanners, so this only adds a button.
 */
export function BarcodeScanner({ onScan, label = "Scan with camera" }: { onScan: (code: string) => void; label?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [active, setActive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    const ready = "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);
    setSupported(ready);
  }, []);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setActive(false);
  }, []);
  useEffect(() => stop, [stop]);

  async function start() {
    setNotice(null);
    if (cameraBlockedByPolicy()) {
      setNotice(`The Shopify admin frame does not allow the camera. ${cameraFallbackText}.`);
      return;
    }
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      stream.current = media;
      setActive(true);
    } catch (error) {
      setNotice(cameraErrorMessage(error));
    }
  }

  useEffect(() => {
    if (!active || !stream.current || !video.current) return;
    const element = video.current;
    element.srcObject = stream.current;
    void element.play().catch(() => undefined);
    const Detector = (window as unknown as { BarcodeDetector: DetectorCtor }).BarcodeDetector;
    const detector = new Detector({ formats: [...barcodeFormats] });
    let last: { code: string; at: number } | null = null;
    let stopped = false;
    const timer = window.setInterval(async () => {
      if (stopped || element.readyState < 2) return;
      try {
        const found = await detector.detect(element);
        const code = found[0]?.rawValue?.trim();
        if (code && acceptScan(last, code, Date.now())) {
          last = { code, at: Date.now() };
          onScanRef.current(code);
        }
      } catch {
        /* a failed frame is skipped */
      }
    }, 250);
    return () => { stopped = true; window.clearInterval(timer); element.srcObject = null; };
  }, [active]);

  if (supported === false) return <p role="note">Camera scanning is not available in this browser. {cameraFallbackText}.</p>;
  return (
    <div>
      {active ? (
        <div>
          <video ref={video} muted playsInline aria-label="Camera preview" style={{ width: "100%", maxWidth: 360, borderRadius: 8 }} />
          <div><button type="button" onClick={stop}>Stop camera</button></div>
        </div>
      ) : (
        <button type="button" onClick={start} disabled={supported === null}>{label}</button>
      )}
      {notice && <p role="alert">{notice}</p>}
    </div>
  );
}

/**
 * Text input plus camera for product codes. Enter (keyboard-wedge scanners) or a camera read resolves the code
 * to a variant of this store and calls onVariant; anything else calls onProblem with the reason.
 */
export function ProductScanField({ label, onVariant, onProblem }: {
  label: string;
  onVariant: (variant: VariantHit, code: string) => void;
  onProblem: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const submit = useCallback(async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    setBusy(true);
    const result = await lookupProductCode(code);
    setBusy(false);
    if (input.current) { input.current.value = ""; input.current.focus(); }
    if (result.status === "found") onVariant(result.variant, code);
    else onProblem(result.message);
  }, [onVariant, onProblem]);
  return (
    <div>
      <label className="logistics-field">
        <span>{label}</span>
        <input
          ref={input} autoComplete="off" spellCheck={false} maxLength={64} readOnly={busy}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void submit(event.currentTarget.value);
          }}
        />
      </label>
      <BarcodeScanner onScan={(code) => void submit(code)} />
    </div>
  );
}
