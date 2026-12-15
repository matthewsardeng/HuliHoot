import { useEffect, useRef, useState } from 'react';
import { extractPairCodeFromQrPayload } from '../../relay/deviceRelay';
import { HootIcon } from '../icons/HootIcon';

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorCtorLike {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

export interface QrCodeScannerProps {
  onCodeDetected: (code: string) => void;
  onCancel: () => void;
}

const SCAN_INTERVAL_MS = 160;

function mapCameraError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Camera permission was denied. Allow camera access or enter the 6-character code below.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return 'No camera was found on this device. Enter the 6-character code below instead.';
  }
  return 'Could not start the camera. Enter the 6-character code below instead.';
}

export function QrCodeScanner({ onCodeDetected, onCancel }: QrCodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const onCodeDetectedRef = useRef(onCodeDetected);
  onCodeDetectedRef.current = onCodeDetected;

  const [status, setStatus] = useState<'starting' | 'scanning' | 'error'>('starting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hintMessage, setHintMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let timerId: number | null = null;
    let decoding = false;

    const stopEverything = () => {
      active = false;
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore track stop errors
          }
        }
        stream = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };

    const start = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setStatus('error');
        setErrorMessage('Camera scanning is not available in this browser. Enter the 6-character code below.');
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        if (errName === 'OverconstrainedError' || errName === 'NotFoundError') {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: true,
              audio: false,
            });
          } catch (fallbackErr) {
            if (!active) return;
            setStatus('error');
            setErrorMessage(mapCameraError(fallbackErr));
            return;
          }
        } else {
          if (!active) return;
          setStatus('error');
          setErrorMessage(mapCameraError(err));
          return;
        }
      }

      if (!active) {
        stopEverything();
        return;
      }

      const video = videoRef.current;
      if (!video) {
        stopEverything();
        return;
      }

      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        // Ignore autoplay race if user already interacted
      }

      if (!active) {
        stopEverything();
        return;
      }

      setStatus('scanning');

      let nativeDetector: BarcodeDetectorLike | null = null;
      const DetectorCtor = (
        globalThis as typeof globalThis & { BarcodeDetector?: BarcodeDetectorCtorLike }
      ).BarcodeDetector;
      if (typeof DetectorCtor === 'function') {
        try {
          nativeDetector = new DetectorCtor({ formats: ['qr_code'] });
        } catch {
          nativeDetector = null;
        }
      }

      let jsQrFn: typeof import('jsqr').default | null = null;
      if (!nativeDetector) {
        try {
          const mod = await import('jsqr');
          jsQrFn = mod.default;
        } catch {
          if (active) {
            setStatus('error');
            setErrorMessage('Could not load the QR scanner. Enter the 6-character code below.');
          }
          stopEverything();
          return;
        }
      }

      if (!active) {
        stopEverything();
        return;
      }

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const handleRawValue = (raw: string) => {
        const pairCode = extractPairCodeFromQrPayload(raw);
        if (pairCode) {
          stopEverything();
          onCodeDetectedRef.current(pairCode);
        } else {
          setHintMessage('That QR code is not a HuliHoot pairing code. Point at the pairing QR on your other device.');
        }
      };

      const scanFrame = async () => {
        if (!active || decoding || !videoRef.current) return;
        const vid = videoRef.current;
        if (vid.readyState < 2 || vid.videoWidth === 0 || vid.videoHeight === 0) return;

        decoding = true;
        try {
          if (nativeDetector) {
            try {
              const found = await nativeDetector.detect(vid);
              if (!active) return;
              const raw = found.find((item) => typeof item.rawValue === 'string' && item.rawValue)?.rawValue;
              if (raw) {
                handleRawValue(raw);
                return;
              }
            } catch {
              // Fall back to bundled jsQR if native BarcodeDetector fails at runtime
              nativeDetector = null;
              if (!jsQrFn) {
                try {
                  const mod = await import('jsqr');
                  jsQrFn = mod.default;
                } catch {
                  if (active) {
                    setStatus('error');
                    setErrorMessage('Could not load the QR scanner. Enter the 6-character code below.');
                  }
                  stopEverything();
                  return;
                }
              }
            }
          }

          if (jsQrFn && ctx) {
            const maxDim = 480;
            const scale = Math.min(1, maxDim / Math.max(vid.videoWidth, vid.videoHeight));
            const width = Math.max(1, Math.round(vid.videoWidth * scale));
            const height = Math.max(1, Math.round(vid.videoHeight * scale));
            if (canvas.width !== width || canvas.height !== height) {
              canvas.width = width;
              canvas.height = height;
            }
            ctx.drawImage(vid, 0, 0, width, height);
            const imageData = ctx.getImageData(0, 0, width, height);
            const decoded = jsQrFn(imageData.data, width, height, {
              inversionAttempts: 'attemptBoth',
            });
            if (!active) return;
            if (decoded?.data) {
              handleRawValue(decoded.data);
            }
          }
        } finally {
          decoding = false;
        }
      };

      timerId = window.setInterval(() => {
        void scanFrame();
      }, SCAN_INTERVAL_MS);
    };

    void start();
    return stopEverything;
  }, []);

  return (
    <div className="hoot-qr-scanner" role="region" aria-label="QR code scanner">
      {status === 'error' ? (
        <div className="hoot-callout hoot-callout-danger flex flex-col gap-2" role="alert">
          <p className="hoot-small m-0 font-semibold">Camera unavailable</p>
          <p className="hoot-small m-0">{errorMessage}</p>
        </div>
      ) : (
        <div className="hoot-qr-viewport">
          <video
            ref={videoRef}
            className="hoot-qr-video"
            autoPlay
            playsInline
            muted
            aria-label="Camera preview for scanning pairing QR code"
          />
          <div className="hoot-qr-frame" aria-hidden="true" />
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className="hoot-muted hoot-small m-0" aria-live="polite">
          {status === 'starting'
            ? 'Starting camera...'
            : status === 'error'
              ? 'Use the 6-character code below instead.'
              : hintMessage ?? 'Point your camera at the pairing QR code on your other device.'}
        </p>
        <button
          type="button"
          className="hoot-btn hoot-btn-compact"
          style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
          onClick={onCancel}
        >
          <HootIcon name="close" size={16} />
          Cancel
        </button>
      </div>
    </div>
  );
}
