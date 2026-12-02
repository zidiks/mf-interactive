import { FilesetResolver, GestureRecognizer, PoseLandmarker } from '@mediapipe/tasks-vision';
import { summarizeHands } from './gestures.js';

let poseLandmarker = null;
let poseDelegate = 'GPU';
let poseInitPromise = null;

let handRecognizer = null;
let handDelegate = 'GPU';
let handInitPromise = null;

let filesetPromise = null;
let lastPoseTime = -1;
let lastHandTime = -1;

async function getFileset() {
  filesetPromise ??= FilesetResolver.forVisionTasks(new URL('./wasm', self.location.href).href);
  return filesetPromise;
}

async function createPoseLandmarker(files, delegate) {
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

async function createHandRecognizer(files, delegate) {
  const options = {
    baseOptions: {
      modelAssetPath: new URL('./gesture_recognizer.task', self.location.href).href,
      delegate,
    },
    runningMode: 'VIDEO',
    numHands: 1,
    minHandDetectionConfidence: 0.26,
    minHandPresenceConfidence: 0.26,
    minTrackingConfidence: 0.26,
    cannedGesturesClassifierOptions: {
      categoryAllowlist: ['Open_Palm', 'Closed_Fist', 'Thumb_Up'],
      scoreThreshold: 0.32,
    },
  };
  if (delegate === 'GPU') options.canvas = new OffscreenCanvas(256, 256);
  return GestureRecognizer.createFromOptions(files, options);
}

function initPose() {
  poseInitPromise ??= (async () => {
    const files = await getFileset();
    try {
      poseDelegate = 'GPU';
      poseLandmarker = await createPoseLandmarker(files, 'GPU');
    } catch {
      poseDelegate = 'CPU';
      poseLandmarker = await createPoseLandmarker(files, 'CPU');
    }
    self.postMessage({ signal: 'pose-ready', delegate: poseDelegate });
  })().catch(error => {
    self.postMessage({ signal: 'pose-error', error: String(error) });
  });
}

function initHand() {
  handInitPromise ??= (async () => {
    const files = await getFileset();
    try {
      handDelegate = 'GPU';
      handRecognizer = await createHandRecognizer(files, 'GPU');
    } catch {
      handDelegate = 'CPU';
      handRecognizer = await createHandRecognizer(files, 'CPU');
    }
    self.postMessage({ signal: 'hand-ready', delegate: handDelegate });
  })().catch(error => {
    self.postMessage({ signal: 'hand-error', error: String(error) });
  });
}

function pick(lm, idx) {
  const p = lm[idx];
  if (!p) return null;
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

async function runHand(frame, time, roi = null) {
  if (!handRecognizer) return [];
  const ts = Math.max(lastHandTime + 1, Math.floor(time));
  lastHandTime = ts;
  let raw;
  try {
    raw = handRecognizer.recognizeForVideo(frame, ts);
  } catch (gpuError) {
    if (handDelegate === 'GPU') {
      handRecognizer.close?.();
      const files = await getFileset();
      handDelegate = 'CPU';
      handRecognizer = await createHandRecognizer(files, 'CPU');
      const retryTs = Math.max(lastHandTime + 1, Math.floor(performance.now()));
      lastHandTime = retryTs;
      raw = handRecognizer.recognizeForVideo(frame, retryTs);
    } else {
      throw gpuError;
    }
  }
  // If inference ran on a zoomed hand-centered ROI crop, remap all 21 landmarks cleanly back to full-frame [0..1]
  if (roi && raw?.landmarks?.length) {
    for (const lmList of raw.landmarks) {
      for (const pt of lmList) {
        pt.x = roi.rx + pt.x * roi.rw;
        pt.y = roi.ry + pt.y * roi.rh;
      }
    }
  }
  return summarizeHands(raw);
}

async function runPose(frame, time) {
  if (!poseLandmarker) return [];
  const ts = Math.max(lastPoseTime + 1, Math.floor(time));
  lastPoseTime = ts;
  let raw;
  try {
    raw = poseLandmarker.detectForVideo(frame, ts);
  } catch (gpuError) {
    if (poseDelegate === 'GPU') {
      poseLandmarker.close?.();
      const files = await getFileset();
      poseDelegate = 'CPU';
      poseLandmarker = await createPoseLandmarker(files, 'CPU');
      const retryTs = Math.max(lastPoseTime + 1, Math.floor(performance.now()));
      lastPoseTime = retryTs;
      raw = poseLandmarker.detectForVideo(frame, retryTs);
    } else {
      throw gpuError;
    }
  }
  return summarizePoses(raw);
}

self.addEventListener('message', async ({ data }) => {
  if (data.signal === 'init') {
    initPose();
    return;
  }
  if (data.signal === 'init-hand') {
    initHand();
    return;
  }

  const { id, kind = 'pose', frame, time, roi = null } = data;
  const t0 = performance.now();
  try {
    if (kind === 'hand') {
      const hands = await runHand(frame, time, roi);
      const ms = Math.round(performance.now() - t0);
      self.postMessage({ id, kind, time, hands, roi, ms, delegate: handDelegate });
      return;
    }
    const poses = await runPose(frame, time);
    const ms = Math.round(performance.now() - t0);
    self.postMessage({ id, kind: 'pose', time, poses, ms, delegate: poseDelegate });
  } catch (error) {
    self.postMessage({ id, kind, time, error: String(error) });
  } finally {
    frame.close();
  }
});
