import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import m from "./mutawif.module.css";

/**
 * The camera, reading QR codes until closed. It stays open so a Mutawif can
 * scan a whole group at the bus door; the same code is not passed on twice
 * within a few seconds. The phone's own reader (BarcodeDetector) where it has
 * one, jsQR (loaded only when needed) where it does not.
 */

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

type Decode = (frame: HTMLCanvasElement) => Promise<string | null>;

async function makeDecoder(): Promise<Decode> {
  const BD = (globalThis as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  if (BD) {
    try {
      const d = new BD({ formats: ["qr_code"] });
      return async (frame) => (await d.detect(frame))[0]?.rawValue ?? null;
    } catch {
      /* listed but not working: use jsQR */
    }
  }
  const { default: jsQR } = await import("jsqr");
  return async (frame) => {
    const ctx = frame.getContext("2d", { willReadFrequently: true })!;
    const img = ctx.getImageData(0, 0, frame.width, frame.height);
    return jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data ?? null;
  };
}

export interface ScanLine {
  ok: boolean;
  text: string;
}

export function Scanner({
  onRead,
  onClose,
  last,
  counted,
  sample,
}: {
  onRead: (text: string) => void;
  onClose: () => void;
  /** what the last scan came to: a name counted, or why not */
  last: ScanLine | null;
  counted: string;
  /** the demo: a button that reads a sample card */
  sample?: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useRef(onRead);
  read.current = onRead;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer = 0;
    const recent = new Map<string, number>();
    const canvas = document.createElement("canvas");
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setProblem(t("This phone cannot use the camera here. Tap names instead."));
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      } catch {
        setProblem(t("The camera is not allowed. Allow it in the browser, or tap names instead."));
        return;
      }
      if (stopped) return stream.getTracks().forEach((x) => x.stop());
      const v = video.current!;
      v.srcObject = stream;
      await v.play().catch(() => undefined);
      const decode = await makeDecoder();
      const tick = async () => {
        if (stopped) return;
        if (v.videoWidth) {
          /* a smaller frame reads faster and a card's code is large */
          const scale = Math.min(1, 640 / v.videoWidth);
          canvas.width = Math.round(v.videoWidth * scale);
          canvas.height = Math.round(v.videoHeight * scale);
          canvas.getContext("2d", { willReadFrequently: true })!.drawImage(v, 0, 0, canvas.width, canvas.height);
          const text = await decode(canvas).catch(() => null);
          const now = Date.now();
          if (text && (recent.get(text) ?? 0) < now - 4000) {
            recent.set(text, now);
            navigator.vibrate?.(60);
            read.current(text);
          }
        }
        timer = window.setTimeout(() => void tick(), 180);
      };
      void tick();
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((x) => x.stop());
    };
  }, []);

  return (
    <div className={m.scanner} role="dialog" aria-label={t("Scan Rafeeq cards")}>
      <div className={m.scanTop}>
        <b>{counted}</b>
        <button type="button" className={m.scanClose} onClick={onClose}>
          {t("Done scanning")}
        </button>
      </div>
      {problem ? (
        <p className={m.scanProblem}>{problem}</p>
      ) : (
        <div className={m.viewfinder}>
          <video ref={video} playsInline muted />
          <span className={m.frame} aria-hidden="true" />
        </div>
      )}
      <p className={m.scanHint}>{t("Hold each pilgrim's Rafeeq card in the square.")}</p>
      {last && (
        <p className={`${m.scanLast} ${last.ok ? m.scanOk : m.scanNo}`} role="status">
          {last.ok ? "✓ " : "✗ "}
          {last.text}
        </p>
      )}
      {sample && (
        <button type="button" className={`${m.big} ${m.ghost}`} onClick={sample}>
          {t("Scan a sample card")}
        </button>
      )}
    </div>
  );
}
