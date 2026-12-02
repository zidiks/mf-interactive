import jsQR from 'jsqr';
import { qrPose } from './feedback.js';

const qrCanvas = new OffscreenCanvas(1, 1);
const qrContext = qrCanvas.getContext('2d', { willReadFrequently: true });
const nativeDetector = typeof BarcodeDetector === 'function'
  ? new BarcodeDetector({ formats: ['qr_code'] })
  : null;
let emptyNativeFrames = 0;

async function readCode(frame) {
  // 1. Prefer hardware-accelerated BarcodeDetector when available (reads angled/glare phone screens in ~1ms)
  let nativeWorked = false;
  if (nativeDetector) {
    try {
      const codes = await nativeDetector.detect(frame);
      nativeWorked = true;
      if (codes && codes.length > 0) {
        emptyNativeFrames = 0;
        const hit = codes[0];
        const pts = hit.cornerPoints;
        const loc = pts?.length >= 4
          ? {
            topLeftCorner: pts[0],
            topRightCorner: pts[1],
            bottomRightCorner: pts[2],
            bottomLeftCorner: pts[3],
          }
          : {
            topLeftCorner: { x: hit.boundingBox.left, y: hit.boundingBox.top },
            topRightCorner: { x: hit.boundingBox.right, y: hit.boundingBox.top },
            bottomRightCorner: { x: hit.boundingBox.right, y: hit.boundingBox.bottom },
            bottomLeftCorner: { x: hit.boundingBox.left, y: hit.boundingBox.bottom },
          };
        return {
          code: hit.rawValue,
          pose: qrPose(loc, frame.width, frame.height),
        };
      }
    } catch {
      nativeWorked = false;
    }
  }

  // If hardware BarcodeDetector succeeded and confirmed no QR, skip heavy CPU jsQR on 5 out of 6 frames!
  // Keeps CPU free for 30fps MediaPipe gesture tracking while still checking quirky inverted screens ~1x/sec.
  if (nativeWorked) {
    emptyNativeFrames++;
    if (emptyNativeFrames % 6 !== 0) return null;
  }

  // 2. Downscaled CPU jsQR fallback (400px wide cuts CPU work by >60% while staying sharp for kiosk QR cards)
  const targetW = Math.min(400, frame.width);
  const targetH = Math.max(1, Math.round((frame.height / frame.width) * targetW));
  if (qrCanvas.width !== targetW || qrCanvas.height !== targetH) {
    qrCanvas.width = targetW;
    qrCanvas.height = targetH;
  }
  qrContext.drawImage(frame, 0, 0, targetW, targetH);
  const pixels = qrContext.getImageData(0, 0, targetW, targetH);
  const found = jsQR(pixels.data, pixels.width, pixels.height, {
    inversionAttempts: nativeWorked ? 'onlyInvert' : 'attemptBoth',
  });
  return found ? {
    code: found.data,
    pose: qrPose(found.location, pixels.width, pixels.height),
  } : null;
}

self.addEventListener('message', async ({ data }) => {
  if (data.signal === 'prepare-hands') {
    self.postMessage({ signal: 'hands-ready' });
    return;
  }

  const { kind, frame, time, id } = data;
  try {
    const result = kind === 'qr' ? await readCode(frame) : [];
    self.postMessage({ id, kind, time, result });
  } catch (error) {
    self.postMessage({ id, kind, time, error: String(error) });
  } finally {
    frame.close();
  }
});
