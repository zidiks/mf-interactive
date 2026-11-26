import jsQR from 'jsqr';
import { qrPose } from './feedback.js';

const qrCanvas = new OffscreenCanvas(1, 1);
const qrContext = qrCanvas.getContext('2d', { willReadFrequently: true });
const nativeDetector = typeof BarcodeDetector === 'function'
  ? new BarcodeDetector({ formats: ['qr_code'] })
  : null;

async function readCode(frame) {
  // 1. Prefer hardware-accelerated BarcodeDetector when available (reads angled/glare phone screens effortlessly)
  if (nativeDetector) {
    try {
      const codes = await nativeDetector.detect(frame);
      if (codes && codes.length > 0) {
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
      // Fall through to jsQR
    }
  }

  // 2. Fallback to jsQR
  if (qrCanvas.width !== frame.width || qrCanvas.height !== frame.height) {
    qrCanvas.width = frame.width;
    qrCanvas.height = frame.height;
  }
  qrContext.drawImage(frame, 0, 0);
  const pixels = qrContext.getImageData(0, 0, frame.width, frame.height);
  const found = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'attemptBoth' });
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
