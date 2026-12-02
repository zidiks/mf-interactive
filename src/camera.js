const RETRY_MS = 1500;
const WORKER_TIMEOUT_MS = 5000;
const OPPOSITE = { left: 'right', right: 'left', up: 'down', down: 'up' };
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

// Exhibition-grade torso-relative wrist wave tracker powered by MediaPipe PoseLandmarker Lite.
// - Selects ONLY the closest foreground person (widest shoulder span), ignoring background crowds.
// - Tracks wrist/hand displacement RELATIVE to shoulder center -> head turns & body sway are 100% ignored!
// - Works even when waving fast or edge-on (ребром), because PoseLandmarker tracks shoulder -> elbow -> wrist.
// - Stroke-segmentation + return-swing recovery FSM: instant rapid consecutive waves, zero return false-triggers.
class PoseWaveTracker {
  #hands = {
    left: { history: [], lastX: 0, lastY: 0, lastAt: -Infinity },
    right: { history: [], lastX: 0, lastY: 0, lastAt: -Infinity },
  };
  // Return-swing & opposite-direction guard FSM
  #inStrokeDir = null;
  #inStrokeHand = null;
  #recoverDir = null;
  #recoverSince = -Infinity;
  #lastWaveDir = null;
  #lastWaveAt = -Infinity;
  #quietSince = null;
  #cooldownUntil = -Infinity;

  reset() {
    for (const h of Object.values(this.#hands)) {
      h.history = [];
      h.lastAt = -Infinity;
    }
    this.#inStrokeDir = null;
    this.#inStrokeHand = null;
    this.#recoverDir = null;
    this.#recoverSince = -Infinity;
    this.#lastWaveDir = null;
    this.#lastWaveAt = -Infinity;
    this.#quietSince = null;
  }

  #handPoint(wrist, index) {
    if (!wrist || wrist.v < 0.35) return null;
    if (index && index.v >= 0.35) {
      return { x: wrist.x * 0.6 + index.x * 0.4, y: wrist.y * 0.6 + index.y * 0.4, v: wrist.v };
    }
    return wrist;
  }

  update(poses, now, { verticalOnly = false } = {}) {
    // 1. Pick the closest foreground person (largest shoulder span >= 0.13)
    const foreground = (poses || [])
      .filter(p => p.shoulderSpan >= 0.13 && p.leftShoulder && p.rightShoulder)
      .sort((a, b) => b.shoulderSpan - a.shoulderSpan);

    const person = foreground[0] || null;
    if (!person) {
      if (this.#recoverDir && now - this.#recoverSince >= 600) {
        this.#recoverDir = null;
        this.#quietSince = null;
      }
      this.#inStrokeDir = null;
      this.#inStrokeHand = null;
      return { person: null, activeHand: null, state: 'idle', command: null, speed: 0 };
    }

    const span = Math.max(0.14, person.shoulderSpan);
    const shCx = (person.leftShoulder.x + person.rightShoulder.x) * 0.5;
    const shCy = (person.leftShoulder.y + person.rightShoulder.y) * 0.5;

    const currentHands = {
      left: this.#handPoint(person.leftWrist, person.leftIndex),
      right: this.#handPoint(person.rightWrist, person.rightIndex),
    };

    let anyMoving = false;
    let bestCandidate = null;
    let bestRawSpeed = 0;
    let bestSide = null;

    for (const side of ['left', 'right']) {
      const pt = currentHands[side];
      const track = this.#hands[side];

      if (!pt) {
        if (now - track.lastAt > 140) track.history = [];
        if (this.#inStrokeHand === side) {
          this.#inStrokeDir = null;
          this.#inStrokeHand = null;
        }
        continue;
      }

      // Coordinates relative to torso center, normalized by shoulder width -> 100% immune to head turns & body sway!
      const relX = (pt.x - shCx) / span;
      const relY = (pt.y - shCy) / span;
      const dtFrame = Math.max(0.02, (now - track.lastAt) / 1000);
      const stepDx = track.lastAt > 0 ? relX - track.lastX : 0;
      const stepDy = track.lastAt > 0 ? relY - track.lastY : 0;
      const stepDist = Math.hypot(stepDx, stepDy);
      const instVx = stepDx / dtFrame;
      const instVy = stepDy / dtFrame;

      track.lastX = relX;
      track.lastY = relY;
      track.lastAt = now;

      if (stepDist > 0.045) anyMoving = true;

      // Release stroke lock as soon as this wrist slows down or reverses into its return swing
      if (this.#inStrokeDir && this.#inStrokeHand === side) {
        const stopped = stepDist < 0.04;
        const reversed =
          (this.#inStrokeDir === 'left' && instVx > 0.45) ||
          (this.#inStrokeDir === 'right' && instVx < -0.45) ||
          (this.#inStrokeDir === 'up' && instVy > 0.45) ||
          (this.#inStrokeDir === 'down' && instVy < -0.45);
        if (stopped || reversed) {
          this.#inStrokeDir = null;
          this.#inStrokeHand = null;
          track.history = [];
        }
      }

      track.history.push({ x: relX, y: relY, t: now });
      while (track.history.length > 0 && now - track.history[0].t > 240) {
        track.history.shift();
      }

      if (track.history.length >= 2) {
        const oldest = track.history[0];
        const dt = (now - oldest.t) / 1000;
        if (dt >= 0.045) {
          const dx = relX - oldest.x;
          const dy = relY - oldest.y;
          const absX = Math.abs(dx);
          const absY = Math.abs(dy);
          const speedX = absX / dt;
          const speedY = absY / dt;

          // Identical proven parameters to the interactive map — either horizontal-only or vertical-only!
          let cand = null;
          let rawSpd = 0;
          if (verticalOnly) {
            if (absY >= 0.48 && speedY >= 2.1 && absY >= absX * 1.4) {
              cand = dy < 0 ? 'up' : 'down';
              rawSpd = speedY;
            }
          } else {
            if (absX >= 0.48 && speedX >= 2.1 && absX >= absY * 1.4) {
              cand = dx < 0 ? 'left' : 'right';
              rawSpd = speedX;
            }
          }

          if (cand && rawSpd > bestRawSpeed) {
            bestCandidate = cand;
            bestRawSpeed = rawSpd;
            bestSide = side;
          }
        }
      }
    }

    // Update return-swing recovery FSM (identical to interactive map!)
    if (this.#recoverDir) {
      const elapsed = now - this.#recoverSince;
      if (!anyMoving) {
        this.#quietSince ??= now;
        if (elapsed >= 1200 && now - this.#quietSince >= 450) {
          this.#recoverDir = null;
          this.#quietSince = null;
        }
      } else {
        this.#quietSince = null;
      }
      if (this.#recoverDir && elapsed >= 2200) {
        this.#recoverDir = null;
        this.#quietSince = null;
      }
    }

    let command = null;
    let speed = 0;

    if (bestCandidate && now >= this.#cooldownUntil) {
      const isOppositeReturn = this.#recoverDir && OPPOSITE[this.#recoverDir] === bestCandidate;
      const isLateReturn =
        this.#lastWaveDir &&
        OPPOSITE[this.#lastWaveDir] === bestCandidate &&
        now - this.#lastWaveAt < 2400 &&
        bestRawSpeed < 3.4;

      if (isOppositeReturn || isLateReturn) {
        this.#inStrokeDir = null;
        this.#inStrokeHand = null;
        this.#quietSince = null;
        this.#hands[bestSide].history = [];
      } else if (this.#inStrokeDir !== bestCandidate) {
        command = bestCandidate;
        speed = clamp((bestRawSpeed - 2.1) / 5.5, 0.15, 1.0);
        this.#inStrokeDir = bestCandidate;
        this.#inStrokeHand = bestSide;
        this.#recoverDir = bestCandidate;
        this.#recoverSince = now;
        this.#lastWaveDir = bestCandidate;
        this.#lastWaveAt = now;
        this.#quietSince = null;
        this.#cooldownUntil = now + 95;
        this.#hands[bestSide].history = [];
      }
    }

    return {
      person,
      activeHand: bestSide || this.#inStrokeHand,
      state: this.#recoverDir ? 'recovering' : 'ready',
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
  #timer = null;
  #reconnect = null;
  #closed = false;
  #mode = 'off';
  #visionMode = 'pose'; // 'pose' (wave tracking) or 'hand-grab' (palm + 3s fist grab for RX divider)
  #generation = 0;
  #qrJob = null;
  #poseJob = null;
  #poseReady = false;
  #handReady = false;
  #id = 0;
  #lastQr = -Infinity;
  #lastPose = -Infinity;
  #blockedUntil = -Infinity;
  #cardTracking = false;
  #poseTracker = new PoseWaveTracker();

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

  // Capture a mirrored, face-centered square portrait DataURL from the live webcam stream
  capturePortrait(person = null) {
    if (!this.ready || !this.#video.videoWidth || !this.#video.videoHeight) return null;
    const vw = this.#video.videoWidth;
    const vh = this.#video.videoHeight;

    // Default center-upper crop if no pose landmarks are present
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

    // Convert mirrored landmark X back to raw video pixel X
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
      this.#timer ??= setInterval(() => this.#sample(), 30);
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      if (this.#closed) return;
      const denied = ['NotAllowedError', 'SecurityError'].includes(error.name);
      const unavailable = ['NotFoundError', 'NotReadableError', 'AbortError'].includes(error.name);
      this.onStatus('camera', denied ? 'denied' : unavailable ? 'unavailable' : 'failed');
      if (unavailable) this.#retryStream();
    }
  }

  #lostStream(stream) {
    if (this.#stream !== stream) return;
    this.#stream = null;
    this.#video.srcObject = null;
    stream.getTracks().forEach(track => track.stop());
    this.#generation++;
    this.#poseTracker.reset();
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
    this.#lastPose = -Infinity;
    this.#cardTracking = false;
    this.#poseTracker.reset();
  }

  setVisionMode(visionMode) {
    const next = visionMode === 'hand-grab'
      ? 'hand-grab'
      : visionMode === 'hybrid'
        ? 'hybrid'
        : 'pose';
    if (next === this.#visionMode) return;
    this.#visionMode = next;
    this.#poseTracker.reset();
    if (next === 'hand-grab' || next === 'hybrid') {
      this.#getPoseWorker();
      this.#poseWorker?.postMessage({ signal: 'init-hand' });
    }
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
    if (message.kind === 'hand') {
      this.onSample({ kind: 'hand-grab', time: message.time, result: message.hands || [] });
      return;
    }
    if (message.kind === 'hybrid') {
      const hands = message.hands || [];
      // Run PoseWaveTracker FIRST so fast waves are never eaten by a 1-frame motion-blur fist/thumb!
      const result = this.#poseTracker.update(message.poses, message.time, { verticalOnly: false });
      this.onSample({ kind: 'pose', time: message.time, result });
      this.onSample({ kind: 'hand-grab', time: message.time, result: hands });
      return;
    }
    const result = this.#poseTracker.update(message.poses, message.time, { verticalOnly: false });
    this.onSample({ kind: 'pose', time: message.time, result });
  }

  async #sample() {
    if (!this.#stream || this.#mode === 'off' || document.hidden) return;
    if (this.#video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

    const now = performance.now();

    // 1. Dedicated QR worker (~7-8x/sec, completely independent from Pose worker)
    if (this.#qrWorker && !this.#qrJob) {
      const qrInterval = this.#cardTracking ? 90 : 135;
      if (now - this.#lastQr >= qrInterval) {
        const job = { id: ++this.#id, time: now, generation: this.#generation };
        this.#qrJob = job;
        this.#lastQr = now;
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

    // 2. Dedicated Pose/Hand worker (~16fps) — runs PoseLandmarker, GestureRecognizer, or both ('hybrid')
    const isHandOnly = this.#visionMode === 'hand-grab';
    const isHybrid = this.#visionMode === 'hybrid';
    const workerReady = isHandOnly ? this.#handReady : isHybrid ? (this.#poseReady && this.#handReady) : this.#poseReady;
    if (this.#poseWorker && workerReady && !this.#poseJob && !this.#cardTracking && now >= this.#blockedUntil) {
      if (now - this.#lastPose >= 58) {
        const job = { id: ++this.#id, time: now, generation: this.#generation };
        this.#poseJob = job;
        this.#lastPose = now;
        try {
          const size = isHandOnly ? 256 : 192;
          const bitmap = await createImageBitmap(this.#video, { resizeWidth: size, resizeHeight: size });
          if (this.#poseJob !== job || job.generation !== this.#generation || !this.#poseWorker) {
            bitmap.close();
            if (this.#poseJob === job) this.#poseJob = null;
          } else {
            const kind = isHandOnly ? 'hand' : isHybrid ? 'hybrid' : 'pose';
            this.#poseWorker.postMessage({ ...job, kind, frame: bitmap }, [bitmap]);
          }
        } catch (error) {
          if (this.#poseJob === job) this.#poseJob = null;
        }
      }
    }
  }

  close() {
    this.#closed = true;
    clearInterval(this.#timer);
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
