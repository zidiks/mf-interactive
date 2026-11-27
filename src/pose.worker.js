import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';

let landmarker = null;
let activeDelegate = 'GPU';
let filesetPromise = null;
let initPromise = null;
let lastVideoTime = -1;

async function getFileset() {
  filesetPromise ??= FilesetResolver.forVisionTasks(new URL('./wasm', self.location.href).href);
  return filesetPromise;
}

async function createLandmarker(files, delegate) {
  const options = {
    baseOptions: {
      modelAssetPath: new URL('./pose_landmarker_lite.task', self.location.href).href,
      delegate,
    },
    runningMode: 'VIDEO',
    numPoses: 2,
    minPoseDetectionConfidence: 0.45,
    minPosePresenceConfidence: 0.45,
    minTrackingConfidence: 0.45,
  };
  if (delegate === 'GPU') options.canvas = new OffscreenCanvas(192, 192);
  return PoseLandmarker.createFromOptions(files, options);
}

function initPose() {
  initPromise ??= (async () => {
    const files = await getFileset();
    try {
      activeDelegate = 'GPU';
      landmarker = await createLandmarker(files, 'GPU');
    } catch {
      activeDelegate = 'CPU';
      landmarker = await createLandmarker(files, 'CPU');
    }
    self.postMessage({ signal: 'pose-ready', delegate: activeDelegate });
  })().catch(error => {
    self.postMessage({ signal: 'pose-error', error: String(error) });
  });
}

function pick(lm, idx) {
  const p = lm[idx];
  if (!p) return null;
  // Mirror X (1 - x) to match visitor view
  return { x: 1 - p.x, y: p.y, v: p.visibility ?? 1 };
}

function summarizePoses(result) {
  if (!result?.landmarks?.length) return [];
  return result.landmarks.map(lm => {
    const ls = pick(lm, 11);
    const rs = pick(lm, 12);
    const shoulderSpan = ls && rs ? Math.hypot(ls.x - rs.x, ls.y - rs.y) : 0;
    return {
      shoulderSpan,
      nose: pick(lm, 0),
      leftShoulder: ls,
      rightShoulder: rs,
      leftElbow: pick(lm, 13),
      rightElbow: pick(lm, 14),
      leftWrist: pick(lm, 15),
      rightWrist: pick(lm, 16),
      leftIndex: pick(lm, 19),
      rightIndex: pick(lm, 20),
    };
  });
}

self.addEventListener('message', async ({ data }) => {
  if (data.signal === 'init') {
    initPose();
    return;
  }

  const { id, frame, time } = data;
  try {
    if (!landmarker) {
      self.postMessage({ id, time, poses: [] });
      return;
    }

    const ts = Math.max(lastVideoTime + 1, Math.floor(time));
    lastVideoTime = ts;

    let raw;
    try {
      raw = landmarker.detectForVideo(frame, ts);
    } catch (gpuError) {
      if (activeDelegate === 'GPU') {
        landmarker.close?.();
        const files = await getFileset();
        activeDelegate = 'CPU';
        landmarker = await createLandmarker(files, 'CPU');
        const retryTs = Math.max(lastVideoTime + 1, Math.floor(performance.now()));
        lastVideoTime = retryTs;
        raw = landmarker.detectForVideo(frame, retryTs);
      } else {
        throw gpuError;
      }
    }

    self.postMessage({ id, time, poses: summarizePoses(raw) });
  } catch (error) {
    self.postMessage({ id, time, error: String(error) });
  } finally {
    frame.close();
  }
});
