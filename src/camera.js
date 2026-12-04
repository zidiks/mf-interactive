import { OneEuro2D, OneEuroFilter } from './filters.js';

const RETRY_MS = 1500;
const WORKER_TIMEOUT_MS = 5000;
const OPPOSITE = { left: 'right', right: 'left', up: 'down', down: 'up' };
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

const WAVE_PROFILES = {
  // Responsive scrolling (Interactive Map & Online Pharmacy)
  scroll: {
    minVis: 0.36,
    maxRelY: 0.78,
    minPresenceMs: 120,
    maxTorsoVx: 0.78,
    minSamples: 3,
    minSameDirSteps: 2,
    minDt: 0.055,
    historyMs: 320,
    minAbsX: 0.40,
    minSpeedX: 1.55,
    axisRatio: 1.35,
    minStraight: 0.74,
    minMonotonic: 0.70,
    cooldownMs: 110,
  },
  // High-intent spin (Wheel of Fortune — irreversible 8-10s spin, zero false triggers!)
  spin: {
    minVis: 0.42,
    maxRelY: 0.62,
    minPresenceMs: 280,
    maxTorsoVx: 0.52,
    minSamples: 4,
    minSameDirSteps: 3,
    minDt: 0.085,
    historyMs: 360,
    minAbsX: 0.50,
    minSpeedX: 1.75,
    axisRatio: 1.45,
    minStraight: 0.76,
    minMonotonic: 0.75,
    cooldownMs: 240,
  },
};

// Exhibition-grade torso-relative wrist wave tracker powered by MediaPipe PoseLandmarker Lite.
// - Selects ONLY the closest foreground person (widest shoulder span), ignoring background crowds.
// - One-Euro adaptive filtering on torso (shCx, shCy, span) and both wrists eliminates jitter & shoulder-turn spikes.
// - Biomechanical intent gates: raised-arm height (relY), landmark visibility, stationary visitor (torsoVx),
//   multi-frame monotonicity & straightness, and profile-specific thresholds ('scroll' vs 'spin').
// - Geometric return-swing guard (startX -> peakX): blocks slow/fast return swings cleanly while re-arming
//   immediately after a brief 220ms pause!
export class PoseWaveTracker {
  #hands = {
    left: this.#makeHandState(),
    right: this.#makeHandState(),
  };
  #torsoX = new OneEuroFilter({ minCutoff: 0.9, beta: 1.8 });
  #torsoY = new OneEuroFilter({ minCutoff: 0.9, beta: 1.8 });
  #torsoSpan = new OneEuroFilter({ minCutoff: 0.7, beta: 0.8 });
  #lastTorsoX = null;
  #lastTorsoAt = -Infinity;
  #lastPoseAt = -Infinity;
  #avgFrameMs = null;
  #personSince = null;

  // Active stroke lock + geometric return-swing corridor guard
  #inStrokeDir = null;
  #inStrokeHand = null;
  #returnGuard = null; // { dir, hand, startX, peakX, firedAt, quietSince }
  #cooldownUntil = -Infinity;

  #makeHandState() {
    return {
      filter: new OneEuro2D({ minCutoff: 1.6, beta: 4.5 }),
      history: [],
      lastX: 0,
      lastY: 0,
      lastAt: -Infinity,
      steadyFrames: 0,
    };
  }

  reset() {
    for (const side of ['left', 'right']) {
      this.#hands[side] = this.#makeHandState();
    }
    this.#torsoX.reset();
    this.#torsoY.reset();
    this.#torsoSpan.reset();
    this.#lastTorsoX = null;
    this.#lastTorsoAt = -Infinity;
    this.#lastPoseAt = -Infinity;
    this.#avgFrameMs = null;
    this.#personSince = null;
    this.#inStrokeDir = null;
    this.#inStrokeHand = null;
    this.#returnGuard = null;
    this.#cooldownUntil = -Infinity;
  }

  #handPoint(wrist, index, minVis) {
    if (!wrist || wrist.v < minVis) return null;
    if (index && index.v >= minVis) {
      return {
        x: wrist.x * 0.6 + index.x * 0.4,
        y: wrist.y * 0.6 + index.y * 0.4,
        v: Math.max(wrist.v, index.v),
      };
    }
    return wrist;
  }

  update(poses, now, { profile = 'scroll' } = {}) {
    const cfg = WAVE_PROFILES[profile] || WAVE_PROFILES.scroll;

    // Track live pose frame interval so wave windows & sample counts adapt seamlessly from 5fps to 30fps!
    if (this.#lastPoseAt > 0) {
      const rawFrameMs = now - this.#lastPoseAt;
      if (rawFrameMs >= 15 && rawFrameMs <= 350) {
        this.#avgFrameMs = this.#avgFrameMs === null
          ? rawFrameMs
          : this.#avgFrameMs * 0.75 + rawFrameMs * 0.25;
      }
    }
    this.#lastPoseAt = now;
    const frameMs = this.#avgFrameMs ?? 40;
    const isVeryLowFps = frameMs >= 115; // < ~8.7 fps (e.g. 6-8fps under heavy GPU load on big TV)
    const isLowFps = frameMs >= 80;      // < 12.5 fps
    const minSamples = isVeryLowFps
      ? 2
      : isLowFps
        ? Math.min(cfg.minSamples, 3)
        : cfg.minSamples;
    const minSameDirSteps = isVeryLowFps
      ? 1
      : isLowFps
        ? Math.min(cfg.minSameDirSteps, 2)
        : cfg.minSameDirSteps;
    const historyMs = Math.max(cfg.historyMs, Math.min(760, Math.round(frameMs * 3.8)));
    const missingGraceMs = Math.max(180, Math.round(frameMs * 2.2));
    const maxStepDt = Math.max(0.28, (frameMs * 2.4) / 1000);
    const maxTorsoDt = Math.max(0.35, (frameMs * 2.5) / 1000);

    // 1. Pick the closest foreground person (largest shoulder span >= 0.10 for larger stand distances)
    const foreground = (poses || [])
      .filter(p => p.shoulderSpan >= 0.10 && p.leftShoulder && p.rightShoulder)
      .sort((a, b) => b.shoulderSpan - a.shoulderSpan);

    const person = foreground[0] || null;
    if (!person) {
      if (this.#returnGuard && now - this.#returnGuard.firedAt >= 650) {
        this.#returnGuard = null;
      }
      this.#inStrokeDir = null;
      this.#inStrokeHand = null;
      this.#personSince = null;
      this.#lastTorsoX = null;
      return {
        person: null,
        activeHand: null,
        steadyRaisedHand: null,
        state: 'idle',
        command: null,
        speed: 0,
      };
    }

    this.#personSince ??= now;
    const rawCx = (person.leftShoulder.x + person.rightShoulder.x) * 0.5;
    const rawCy = (person.leftShoulder.y + person.rightShoulder.y) * 0.5;
    const rawSpan = Math.max(0.11, person.shoulderSpan);

    const torsoDt = this.#lastTorsoAt > 0 ? Math.max(0.012, (now - this.#lastTorsoAt) / 1000) : 0.033;
    const shCx = this.#torsoX.filter(rawCx, torsoDt);
    const shCy = this.#torsoY.filter(rawCy, torsoDt);
    const span = Math.max(0.11, this.#torsoSpan.filter(rawSpan, torsoDt));

    const torsoVx = this.#lastTorsoX !== null && torsoDt < maxTorsoDt
      ? Math.abs(shCx - this.#lastTorsoX) / torsoDt
      : 0;
    this.#lastTorsoX = shCx;
    this.#lastTorsoAt = now;

    const personStable = (now - this.#personSince) >= cfg.minPresenceMs;
    const visitorStationary = torsoVx <= cfg.maxTorsoVx;

    const currentHands = {
      left: this.#handPoint(person.leftWrist, person.leftIndex, cfg.minVis),
      right: this.#handPoint(person.rightWrist, person.rightIndex, cfg.minVis),
    };

    let bestCandidate = null;
    let bestRawSpeed = 0;
    let bestSide = null;
    let bestStartX = 0;
    let bestRelX = 0;
    let maxStepSpeed = 0;
    let steadyRaisedHand = null;
    let bestSteadyY = Infinity;

    for (const side of ['left', 'right']) {
      const pt = currentHands[side];
      const track = this.#hands[side];

      if (!pt) {
        if (now - track.lastAt > missingGraceMs) {
          track.history = [];
          track.filter.reset();
        }
        track.steadyFrames = 0;
        if (this.#inStrokeHand === side) {
          this.#inStrokeDir = null;
          this.#inStrokeHand = null;
        }
        continue;
      }

      const dtFrame = track.lastAt > 0 ? Math.max(0.012, (now - track.lastAt) / 1000) : 0.033;
      const smoothPt = track.filter.filter(pt.x, pt.y, dtFrame);

      // Torso-relative normalized coordinates (immune to head turns & mild sway)
      const relX = (smoothPt.x - shCx) / span;
      const relY = (smoothPt.y - shCy) / span;
      const stepDx = track.lastAt > 0 && dtFrame < maxStepDt ? relX - track.lastX : 0;
      const stepDy = track.lastAt > 0 && dtFrame < maxStepDt ? relY - track.lastY : 0;
      const stepDist = Math.hypot(stepDx, stepDy);
      const stepSpeed = stepDist / dtFrame;
      const instVx = stepDx / dtFrame;

      track.lastX = relX;
      track.lastY = relY;
      track.lastAt = now;

      if (stepSpeed > maxStepSpeed) maxStepSpeed = stepSpeed;

      // Track whether this hand is raised in the active gesture zone and steady (for Pose-Gated ROI Hand Recognition!)
      const inRaisedHandZone =
        relY <= 0.56 &&
        smoothPt.y > 0.05 && smoothPt.y < 0.92 &&
        smoothPt.x > 0.05 && smoothPt.x < 0.95;
      if (inRaisedHandZone && stepSpeed < 1.15) {
        track.steadyFrames = Math.min(10, track.steadyFrames + 1);
      } else {
        track.steadyFrames = 0;
      }
      if (track.steadyFrames >= 2 && smoothPt.y < bestSteadyY) {
        bestSteadyY = smoothPt.y;
        steadyRaisedHand = { x: smoothPt.x, y: smoothPt.y, span, side };
      }

      // Update geometric return-guard peak while the same hand finishes its follow-through
      if (this.#returnGuard && this.#returnGuard.hand === side) {
        if (this.#returnGuard.dir === 'right' && relX > this.#returnGuard.peakX) {
          this.#returnGuard.peakX = relX;
        } else if (this.#returnGuard.dir === 'left' && relX < this.#returnGuard.peakX) {
          this.#returnGuard.peakX = relX;
        }
      }

      // Release active stroke lock as soon as wrist decelerates or reverses
      if (this.#inStrokeDir && this.#inStrokeHand === side) {
        const stopped = stepSpeed < 0.55;
        const reversed =
          (this.#inStrokeDir === 'left' && instVx > 0.45) ||
          (this.#inStrokeDir === 'right' && instVx < -0.45);
        if (stopped || reversed) {
          this.#inStrokeDir = null;
          this.#inStrokeHand = null;
          track.history = [];
        }
      }

      // Raised-arm height gate: ignore hands down at waist / pockets!
      if (relY > cfg.maxRelY) {
        track.history = [];
        continue;
      }

      track.history.push({ x: relX, y: relY, t: now });
      while (track.history.length > 0 && now - track.history[0].t > historyMs) {
        track.history.shift();
      }

      if (personStable && visitorStationary && track.history.length >= minSamples) {
        // Scan clean suffixes [startIdx .. last] so a natural wind-up before the wave
        // never pollutes dx, straightness, or monotonicity!
        const lastIdx = track.history.length - 1;
        const maxStart = track.history.length - minSamples;
        for (let startIdx = 0; startIdx <= maxStart; startIdx++) {
          const oldest = track.history[startIdx];
          const dt = (now - oldest.t) / 1000;
          if (dt < cfg.minDt) break; // newer startIdx will have even smaller dt

          const dx = relX - oldest.x;
          const dy = relY - oldest.y;
          const absX = Math.abs(dx);
          const absY = Math.abs(dy);
          const speedX = absX / dt;

          if (absX < cfg.minAbsX || speedX < cfg.minSpeedX || absX < absY * cfg.axisRatio) {
            continue;
          }

          // Multi-frame monotonicity & straightness (kills 1-2 frame MediaPipe teleports & fidgets!)
          const dirSign = dx < 0 ? -1 : 1;
          let pathLen = 0;
          let sameDirSteps = 0;
          let totalSteps = 0;
          for (let i = startIdx + 1; i <= lastIdx; i++) {
            const sdx = track.history[i].x - track.history[i - 1].x;
            const sdy = track.history[i].y - track.history[i - 1].y;
            pathLen += Math.hypot(sdx, sdy);
            if (Math.abs(sdx) > 0.012) {
              totalSteps++;
              if (Math.sign(sdx) === dirSign) sameDirSteps++;
            }
          }
          const netDist = Math.hypot(dx, dy);
          const straightness = pathLen > 0.001 ? netDist / pathLen : 0;
          const monotonic = totalSteps > 0 ? sameDirSteps / totalSteps : 0;
          const singleStepOk = sameDirSteps > 1 || absX >= cfg.minAbsX * 1.15;

          if (
            sameDirSteps >= minSameDirSteps &&
            singleStepOk &&
            straightness >= cfg.minStraight &&
            monotonic >= cfg.minMonotonic &&
            speedX > bestRawSpeed
          ) {
            bestCandidate = dx < 0 ? 'left' : 'right';
            bestRawSpeed = speedX;
            bestSide = side;
            bestStartX = oldest.x;
            bestRelX = relX;
          }
        }
      }
    }

    // Update geometric return-swing guard:
    // Re-arms quickly after 220ms of genuine hand stillness (no 2.4s dead freeze!),
    // while blocking slow or fast return swings inside the return corridor!
    if (this.#returnGuard) {
      const elapsed = now - this.#returnGuard.firedAt;
      if (maxStepSpeed < 0.45) {
        this.#returnGuard.quietSince ??= now;
        if (elapsed >= 320 && now - this.#returnGuard.quietSince >= 220) {
          this.#returnGuard = null;
        }
      } else {
        this.#returnGuard.quietSince = null;
      }
      if (this.#returnGuard && elapsed >= 2600) {
        this.#returnGuard = null;
      }
    }

    let command = null;
    let speed = 0;

    if (bestCandidate && now >= this.#cooldownUntil) {
      let blockedAsReturn = false;
      if (this.#returnGuard && OPPOSITE[this.#returnGuard.dir] === bestCandidate) {
        const elapsed = now - this.#returnGuard.firedAt;
        // Geometric corridor check: is the arm simply returning toward where the last wave started?
        const insideReturnCorridor = this.#returnGuard.dir === 'right'
          ? bestRelX > this.#returnGuard.startX - 0.34
          : bestRelX < this.#returnGuard.startX + 0.34;
        const deliberateStrongReverse = !insideReturnCorridor && bestRawSpeed >= 3.2 && elapsed >= 450;
        if (elapsed < 550 || (insideReturnCorridor && !deliberateStrongReverse)) {
          blockedAsReturn = true;
        }
      }

      if (blockedAsReturn) {
        this.#inStrokeDir = null;
        this.#inStrokeHand = null;
        if (this.#returnGuard) this.#returnGuard.quietSince = null;
        this.#hands[bestSide].history = [];
      } else if (this.#inStrokeDir !== bestCandidate) {
        command = bestCandidate;
        speed = clamp((bestRawSpeed - cfg.minSpeedX) / 5.5, 0.15, 1.0);
        this.#inStrokeDir = bestCandidate;
        this.#inStrokeHand = bestSide;
        this.#returnGuard = {
          dir: bestCandidate,
          hand: bestSide,
          startX: bestStartX,
          peakX: bestRelX,
          firedAt: now,
          quietSince: null,
        };
        this.#cooldownUntil = now + cfg.cooldownMs;
        this.#hands[bestSide].history = [];
      }
    }

    return {
      person,
      activeHand: bestSide || this.#inStrokeHand,
      steadyRaisedHand,
      state: this.#returnGuard ? 'recovering' : (!visitorStationary ? 'walking' : 'ready'),
      command,
      speed,
    };
  }
}

export class Camera {
  #video = document.createElement('video');
  #qrWorker = null;
  #poseWorker = null;
  #stream = null;
  #connection = null;
  #fallbackTimer = null;
  #vfcHandle = null;
  #reconnect = null;
  #closed = false;
  #mode = 'off';
  #visionMode = 'pose'; // 'pose' | 'hand-grab' | 'hybrid'
  #waveProfile = 'scroll'; // 'scroll' | 'spin'
  #generation = 0;
  #qrJob = null;
  #poseJob = null;
  #poseReady = false;
  #handReady = false;
  #id = 0;
  #lastQr = -Infinity;
  #blockedUntil = -Infinity;
  #cardTracking = false;
  #poseTracker = new PoseWaveTracker();

  // Dynamic ROI & Pose-Gated Hand Recognition state
  #steadyHandTarget = null; // { x, y, span } from PoseWaveTracker for 'hybrid' mode
  #hybridNextHand = false;
  #hybridSentEmptyHand = true;
  #lastRxHand = null; // { x, y, size } from GestureRecognizer for 'hand-grab' ROI zoom
  #activeRoi = null;  // mirrored { mirX, mirY, mirW, mirH } for debug overlay
  #telemetry = { ms: 0, delegate: '', fps: 0, roiActive: false };
  #lastInferAt = -Infinity;

  constructor({ onSample, onStatus }) {
    this.onSample = onSample;
    this.onStatus = onStatus;
    this.#video.muted = true;
    this.#video.playsInline = true;
  }

  get video() {
    return this.#video;
  }

  get ready() {
    return Boolean(this.#stream && this.#video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
  }

  get telemetry() {
    return { ...this.#telemetry, activeRoi: this.#activeRoi };
  }

  // Capture a mirrored, face-centered square portrait DataURL from the live webcam stream
  capturePortrait(person = null) {
    if (!this.ready || !this.#video.videoWidth || !this.#video.videoHeight) return null;
    const vw = this.#video.videoWidth;
    const vh = this.#video.videoHeight;

    let mirCx = 0.5;
    let mirCy = 0.43;
    let cropSize = Math.min(vw, vh) * 0.68;

    if (person?.nose && person.nose.v >= 0.35) {
      mirCx = person.nose.x;
      mirCy = person.nose.y + 0.04;
      if (person.shoulderSpan >= 0.12) {
        cropSize = clamp(person.shoulderSpan * vw * 1.55, Math.min(vw, vh) * 0.38, Math.min(vw, vh) * 0.92);
      }
    } else if (person?.leftShoulder && person?.rightShoulder) {
      mirCx = (person.leftShoulder.x + person.rightShoulder.x) * 0.5;
      mirCy = Math.max(0.18, (person.leftShoulder.y + person.rightShoulder.y) * 0.5 - person.shoulderSpan * 0.45);
      cropSize = clamp(person.shoulderSpan * vw * 1.65, Math.min(vw, vh) * 0.42, Math.min(vw, vh) * 0.92);
    }

    const rawCx = (1 - mirCx) * vw;
    const rawCy = mirCy * vh;
    const half = cropSize * 0.5;
    const sx = clamp(rawCx - half, 0, Math.max(0, vw - cropSize));
    const sy = clamp(rawCy - half, 0, Math.max(0, vh - cropSize));
    const sSize = Math.min(cropSize, vw - sx, vh - sy);

    const out = document.createElement('canvas');
    out.width = 256;
    out.height = 256;
    const ctx = out.getContext('2d');
    ctx.save();
    ctx.translate(256, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(this.#video, sx, sy, sSize, sSize, 0, 0, 256, 256);
    ctx.restore();
    try {
      return out.toDataURL('image/jpeg', 0.88);
    } catch {
      return null;
    }
  }

  start() {
    if (this.#closed || this.#stream) return;
    this.#connection ??= this.#connect().finally(() => { this.#connection = null; });
    return this.#connection;
  }

  async #connect() {
    this.onStatus('camera', 'loading');
    let stream;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('insecure');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
      if (this.#closed) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }

      this.#video.srcObject = stream;
      await this.#video.play();
      if (this.#closed) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.#stream = stream;
      const [track] = stream.getVideoTracks();
      track.addEventListener('ended', () => this.#lostStream(stream), { once: true });
      this.onStatus('camera', 'ready');
      this.#getQrWorker();
      this.#getPoseWorker();
      this.#startFramePump();
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      if (this.#closed) return;
      const denied = ['NotAllowedError', 'SecurityError'].includes(error.name);
      const unavailable = ['NotFoundError', 'NotReadableError', 'AbortError'].includes(error.name);
      this.onStatus('camera', denied ? 'denied' : unavailable ? 'unavailable' : 'failed');
      if (unavailable) this.#retryStream();
    }
  }

  // Synchronized frame pump using requestVideoFrameCallback (0 duplicate frames, <1ms phase latency!)
  #startFramePump() {
    this.#stopFramePump();
    if (typeof this.#video.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        if (this.#closed || !this.#stream) return;
        this.#sample();
        this.#vfcHandle = this.#video.requestVideoFrameCallback(onFrame);
      };
      this.#vfcHandle = this.#video.requestVideoFrameCallback(onFrame);
    } else {
      this.#fallbackTimer = setInterval(() => this.#sample(), 33);
    }
  }

  #stopFramePump() {
    if (this.#vfcHandle !== null && typeof this.#video.cancelVideoFrameCallback === 'function') {
      this.#video.cancelVideoFrameCallback(this.#vfcHandle);
      this.#vfcHandle = null;
    }
    if (this.#fallbackTimer !== null) {
      clearInterval(this.#fallbackTimer);
      this.#fallbackTimer = null;
    }
  }

  #lostStream(stream) {
    if (this.#stream !== stream) return;
    this.#stopFramePump();
    this.#stream = null;
    this.#video.srcObject = null;
    stream.getTracks().forEach(track => track.stop());
    this.#generation++;
    this.#poseTracker.reset();
    this.#steadyHandTarget = null;
    this.#lastRxHand = null;
    this.#activeRoi = null;
    this.onStatus('camera', 'unavailable');
    this.#retryStream();
  }

  #retryStream() {
    if (this.#reconnect !== null || this.#closed) return;
    this.#reconnect = setTimeout(() => {
      this.#reconnect = null;
      this.start();
    }, RETRY_MS);
  }

  setMode(mode) {
    if (mode === this.#mode) return;
    this.#mode = mode;
    this.#generation++;
    this.#lastQr = -Infinity;
    this.#cardTracking = false;
    this.#poseTracker.reset();
    this.#steadyHandTarget = null;
    this.#lastRxHand = null;
    this.#activeRoi = null;
  }

  setVisionMode(visionMode, waveProfile = 'scroll') {
    const next = visionMode === 'hand-grab'
      ? 'hand-grab'
      : visionMode === 'hybrid'
        ? 'hybrid'
        : 'pose';
    const nextProfile = waveProfile === 'spin' ? 'spin' : 'scroll';
    this.#waveProfile = nextProfile;
    if (next === this.#visionMode) {
      this.#poseTracker.reset();
      return;
    }
    this.#visionMode = next;
    this.#poseTracker.reset();
    this.#steadyHandTarget = null;
    this.#hybridNextHand = false;
    this.#hybridSentEmptyHand = true;
    this.#lastRxHand = null;
    this.#activeRoi = null;
    if (next === 'hand-grab' || next === 'hybrid') {
      this.#getPoseWorker();
      this.#poseWorker?.postMessage({ signal: 'init-hand' });
    }
  }

  resetWaveTracker() {
    this.#poseTracker.reset();
    this.#steadyHandTarget = null;
  }

  prepareHands() {
    this.#getPoseWorker();
  }

  deferHands(until) {
    this.#blockedUntil = Math.max(this.#blockedUntil, until);
  }

  setCardTracking(tracking) {
    this.#cardTracking = tracking;
  }

  #getQrWorker() {
    if (this.#qrWorker || this.#closed) return;
    try {
      this.#qrWorker = new Worker(new URL('./vision-worker.js', import.meta.url), { name: 'MF QR' });
      this.#qrWorker.addEventListener('message', event => this.#receiveQr(event.data));
      this.#qrWorker.addEventListener('error', event => this.#qrFailed(event.message));
    } catch (error) {
      this.onStatus('vision', 'error', String(error));
    }
  }

  #getPoseWorker() {
    if (this.#poseWorker || this.#closed) return;
    try {
      this.#poseWorker = new Worker(new URL('./pose-worker.js', import.meta.url), { name: 'MF Pose' });
      this.#poseWorker.addEventListener('message', event => this.#receivePose(event.data));
      this.#poseWorker.addEventListener('error', event => this.#poseFailed(event.message));
      this.#poseWorker.postMessage({ signal: 'init' });
      if (this.#visionMode === 'hand-grab' || this.#visionMode === 'hybrid') {
        this.#poseWorker.postMessage({ signal: 'init-hand' });
      }
    } catch (error) {
      this.onStatus('hands', 'error', String(error));
    }
  }

  #qrFailed(reason) {
    this.#qrWorker?.terminate();
    this.#qrWorker = null;
    this.#qrJob = null;
    this.onStatus('vision', 'error', reason);
  }

  #poseFailed(reason) {
    this.#poseWorker?.terminate();
    this.#poseWorker = null;
    this.#poseJob = null;
    this.#poseReady = false;
    this.#handReady = false;
    this.onStatus('hands', 'error', reason);
  }

  #receiveQr(message) {
    if (message.signal) return;
    const job = this.#qrJob;
    if (!job || job.id !== message.id) return;
    this.#qrJob = null;
    if (job.generation !== this.#generation) return;
    if (message.error) {
      this.onStatus('vision', 'error', message.error);
    } else {
      this.onStatus('vision', 'ready');
      this.onSample(message);
    }
  }

  #receivePose(message) {
    if (message.signal === 'pose-ready') {
      this.#poseReady = true;
      this.onStatus('hands', 'ready');
      return;
    }
    if (message.signal === 'hand-ready') {
      this.#handReady = true;
      this.onStatus('hands', 'ready');
      return;
    }
    if (message.signal === 'pose-error' || message.signal === 'hand-error') {
      if (message.signal === 'pose-error') this.#poseReady = false;
      if (message.signal === 'hand-error') this.#handReady = false;
      this.onStatus('hands', 'error', message.error);
      return;
    }
    const job = this.#poseJob;
    if (!job || job.id !== message.id) return;
    this.#poseJob = null;
    if (job.generation !== this.#generation) return;
    if (message.error) {
      this.#poseFailed(message.error);
      return;
    }

    // Update live telemetry (inference ms, delegate, effective FPS)
    const now = performance.now();
    const dtMs = this.#lastInferAt > 0 ? Math.max(16, now - this.#lastInferAt) : 33;
    this.#lastInferAt = now;
    const instFps = 1000 / dtMs;
    this.#telemetry.fps = this.#telemetry.fps
      ? Math.round(this.#telemetry.fps * 0.8 + instFps * 0.2)
      : Math.round(instFps);
    if (Number.isFinite(message.ms)) this.#telemetry.ms = message.ms;
    if (message.delegate) this.#telemetry.delegate = message.delegate;
    this.#telemetry.roiActive = Boolean(message.roi);

    if (message.kind === 'hand') {
      const hands = message.hands || [];
      if (this.#visionMode === 'hand-grab') {
        // Track hand for dynamic 3x ROI zoom on the next frame; instant fallback to full-frame on miss!
        this.#lastRxHand = hands.length > 0 ? hands[0] : null;
      }
      this.onSample({ kind: 'hand-grab', time: message.time, result: hands });
      return;
    }

    const result = this.#poseTracker.update(message.poses, message.time, {
      profile: this.#waveProfile,
    });

    // Pose-Gated Hand Recognition for 'hybrid' mode (Online Pharmacy):
    // Only invoke GestureRecognizer when Pose sees a raised, stationary wrist!
    if (this.#visionMode === 'hybrid') {
      this.#steadyHandTarget = result.steadyRaisedHand;
      if (!this.#steadyHandTarget && !this.#hybridSentEmptyHand) {
        this.#hybridSentEmptyHand = true;
        this.#activeRoi = null;
        this.onSample({ kind: 'hand-grab', time: message.time, result: [] });
      }
    }

    this.onSample({ kind: 'pose', time: message.time, result });
  }

  // Build a square, native-resolution hand-centered ROI bitmap (256x256) so small/distant hands are 3x-4x sharper!
  async #createHandBitmap(targetMirX, targetMirY, desiredBoxPx) {
    const vw = this.#video.videoWidth;
    const vh = this.#video.videoHeight;
    if (!vw || !vh) {
      const bitmap = await createImageBitmap(this.#video, { resizeWidth: 256, resizeHeight: 256 });
      return { bitmap, roi: null };
    }
    const minDim = Math.min(vw, vh);
    const cropPx = Math.round(clamp(desiredBoxPx, 200, minDim));
    // If crop is already almost full frame, skip cropping
    if (cropPx >= minDim * 0.92) {
      this.#activeRoi = null;
      const bitmap = await createImageBitmap(this.#video, { resizeWidth: 256, resizeHeight: 256 });
      return { bitmap, roi: null };
    }

    const rawCx = (1 - targetMirX) * vw;
    const rawCy = targetMirY * vh;
    const sx = Math.round(clamp(rawCx - cropPx * 0.5, 0, vw - cropPx));
    const sy = Math.round(clamp(rawCy - cropPx * 0.5, 0, vh - cropPx));

    const roi = {
      rx: sx / vw,
      ry: sy / vh,
      rw: cropPx / vw,
      rh: cropPx / vh,
    };
    this.#activeRoi = {
      mirX: 1 - (sx + cropPx) / vw,
      mirY: sy / vh,
      mirW: cropPx / vw,
      mirH: cropPx / vh,
    };
    const bitmap = await createImageBitmap(this.#video, sx, sy, cropPx, cropPx, {
      resizeWidth: 256,
      resizeHeight: 256,
    });
    return { bitmap, roi };
  }

  async #sample() {
    if (!this.#stream || this.#mode === 'off' || document.hidden) return;
    if (this.#video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

    const now = performance.now();

    // 1. Dedicated QR worker (staggered, zero contention with Pose/Hand)
    let launchedQrThisFrame = false;
    if (this.#qrWorker && !this.#qrJob) {
      const qrInterval = this.#cardTracking ? 85 : (this.#mode === 'interactive' ? 210 : 140);
      if (now - this.#lastQr >= qrInterval) {
        const job = { id: ++this.#id, time: now, generation: this.#generation };
        this.#qrJob = job;
        this.#lastQr = now;
        launchedQrThisFrame = true;
        try {
          const bitmap = await createImageBitmap(this.#video);
          if (this.#qrJob !== job || job.generation !== this.#generation || !this.#qrWorker) {
            bitmap.close();
            if (this.#qrJob === job) this.#qrJob = null;
          } else {
            this.#qrWorker.postMessage({ ...job, kind: 'qr', frame: bitmap }, [bitmap]);
          }
        } catch (error) {
          if (this.#qrJob === job) this.#qrJob = null;
          this.onStatus('vision', 'error', String(error));
        }
      }
    } else if (this.#qrJob && now - this.#qrJob.time > WORKER_TIMEOUT_MS) {
      this.#qrFailed('The QR worker stopped responding.');
    }

    // 2. Native-rate (up to 30fps, zero artificial throttle!) Pose / ROI-Hand worker
    if (launchedQrThisFrame) return; // stagger bitmap creation across frames to keep main thread crisp
    const isHandOnly = this.#visionMode === 'hand-grab';
    const isHybrid = this.#visionMode === 'hybrid';
    const workerReady = isHandOnly ? this.#handReady : this.#poseReady;
    if (!this.#poseWorker || !workerReady || this.#poseJob || this.#cardTracking || now < this.#blockedUntil) {
      return;
    }

    const job = { id: ++this.#id, time: now, generation: this.#generation };
    this.#poseJob = job;

    try {
      // Decide whether this frame runs high-res ROI Hand Recognition or full-frame Pose
      const runHybridHand = isHybrid && this.#handReady && this.#steadyHandTarget && this.#hybridNextHand;
      if (isHybrid) {
        this.#hybridNextHand = Boolean(this.#steadyHandTarget && this.#handReady) ? !this.#hybridNextHand : false;
      }

      if (isHandOnly || runHybridHand) {
        let bitmap;
        let roi = null;
        if (runHybridHand) {
          const t = this.#steadyHandTarget;
          this.#hybridSentEmptyHand = false;
          const vw = this.#video.videoWidth || 640;
          const desiredPx = Math.max(220, t.span * vw * 1.45);
          ({ bitmap, roi } = await this.#createHandBitmap(t.x, t.y - 0.03, desiredPx));
        } else if (isHandOnly && this.#lastRxHand && this.#lastRxHand.size < 0.17) {
          // Zoom in on smaller/medium hands during RX fist-grab & drag for 3x higher landmark detail!
          const h = this.#lastRxHand;
          const maxDim = Math.max(this.#video.videoWidth || 640, this.#video.videoHeight || 480);
          const desiredPx = h.size * maxDim * 3.8;
          ({ bitmap, roi } = await this.#createHandBitmap(h.x, h.y, desiredPx));
        } else {
          this.#activeRoi = null;
          bitmap = await createImageBitmap(this.#video, { resizeWidth: 256, resizeHeight: 256 });
        }

        if (this.#poseJob !== job || job.generation !== this.#generation || !this.#poseWorker) {
          bitmap.close();
          if (this.#poseJob === job) this.#poseJob = null;
        } else {
          this.#poseWorker.postMessage({ ...job, kind: 'hand', frame: bitmap, roi }, [bitmap]);
        }
        return;
      }

      // Full-frame PoseLandmarker Lite (192x192, fast 25-30fps!)
      if (!isHybrid) this.#activeRoi = null;
      const bitmap = await createImageBitmap(this.#video, { resizeWidth: 192, resizeHeight: 192 });
      if (this.#poseJob !== job || job.generation !== this.#generation || !this.#poseWorker) {
        bitmap.close();
        if (this.#poseJob === job) this.#poseJob = null;
      } else {
        this.#poseWorker.postMessage({ ...job, kind: 'pose', frame: bitmap }, [bitmap]);
      }
    } catch {
      if (this.#poseJob === job) this.#poseJob = null;
    }
  }

  close() {
    this.#closed = true;
    this.#stopFramePump();
    clearTimeout(this.#reconnect);
    this.#qrWorker?.terminate();
    this.#poseWorker?.terminate();
    this.#qrWorker = null;
    this.#poseWorker = null;
    this.#qrJob = null;
    this.#poseJob = null;
    this.#stream?.getTracks().forEach(track => track.stop());
    this.#stream = null;
    this.#video.srcObject = null;
  }
}
