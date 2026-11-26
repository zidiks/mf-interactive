const RETRY_MS = 1500;
const WORKER_TIMEOUT_MS = 5000;
const MOTION_W = 48;
const MOTION_H = 36;

// Ultra-fast (<0.3ms) optical-flow / motion-centroid wave detector.
// Distinguishes sharp intentional waves from gentle hand-return motion with minimal lag.
class MotionWaveDetector {
  #canvas = document.createElement('canvas');
  #ctx;
  #prevLuma = null;
  #history = [];
  #cooldownUntil = -Infinity;
  #lastDir = null;
  #lastSpeed = 0;
  #lastDirUntil = -Infinity;
  #quietFrames = 0;
  #debugMask = new Uint8Array(MOTION_W * MOTION_H);

  constructor() {
    this.#canvas.width = MOTION_W;
    this.#canvas.height = MOTION_H;
    this.#ctx = this.#canvas.getContext('2d', { willReadFrequently: true });
  }

  reset() {
    this.#prevLuma = null;
    this.#history = [];
    this.#lastDir = null;
    this.#lastSpeed = 0;
    this.#quietFrames = 0;
    this.#debugMask.fill(0);
  }

  update(video, now) {
    const ctx = this.#ctx;
    // Draw mirrored tiny frame so X matches visitor's left -> right
    ctx.save();
    ctx.translate(MOTION_W, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, MOTION_W, MOTION_H);
    ctx.restore();

    const data = ctx.getImageData(0, 0, MOTION_W, MOTION_H).data;
    const total = MOTION_W * MOTION_H;
    const luma = new Uint8Array(total);
    for (let i = 0, p = 0; i < total; i++, p += 4) {
      luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }

    if (!this.#prevLuma) {
      this.#prevLuma = luma;
      return { active: false, mass: 0, cx: 0.5, cy: 0.5, command: null, mask: this.#debugMask, w: MOTION_W, h: MOTION_H };
    }

    let sumX = 0;
    let sumY = 0;
    let count = 0;
    const prev = this.#prevLuma;
    const mask = this.#debugMask;

    for (let y = 0; y < MOTION_H; y++) {
      const row = y * MOTION_W;
      for (let x = 0; x < MOTION_W; x++) {
        const idx = row + x;
        const diff = Math.abs(luma[idx] - prev[idx]);
        if (diff > 24) {
          mask[idx] = 1;
          sumX += x;
          sumY += y;
          count++;
        } else {
          mask[idx] = 0;
        }
      }
    }
    this.#prevLuma = luma;

    const mass = count / total;
    const active = mass >= 0.022 && mass <= 0.62;
    const cx = count > 0 ? (sumX / count) / MOTION_W : 0.5;
    const cy = count > 0 ? (sumY / count) / MOTION_H : 0.5;

    if (active) {
      this.#quietFrames = 0;
      this.#history.push({ x: cx, y: cy, t: now });
    } else {
      this.#quietFrames++;
      // Once hand settles or leaves frame for ~140ms, immediately clear return-swing lock so next wave is instant
      if (this.#quietFrames >= 4) {
        this.#lastDir = null;
        this.#lastSpeed = 0;
        this.#history = [];
      }
    }

    while (this.#history.length > 0 && now - this.#history[0].t > 240) {
      this.#history.shift();
    }

    let command = null;
    if (active && now >= this.#cooldownUntil && this.#history.length >= 2) {
      const oldest = this.#history[0];
      const dt = (now - oldest.t) / 1000;
      if (dt >= 0.04) {
        const dx = cx - oldest.x;
        const dy = cy - oldest.y;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        const speedX = absX / dt;
        const speedY = absY / dt;

        // Sharp horizontal wave: works even when hand suddenly enters frame mid-wave
        if (absX >= 0.145 && speedX >= 0.72 && absX >= absY * 1.4) {
          const dir = dx < 0 ? 'left' : 'right';
          const inReturnWindow = this.#lastDir && this.#lastDir !== dir && now < this.#lastDirUntil;
          // Gentle return swing is ignored; only an unmistakably sharper & wider reverse flick overrides it
          const overridesReturn = speedX >= Math.max(1.45, this.#lastSpeed * 1.05) && absX >= 0.24;

          if (!inReturnWindow || overridesReturn) {
            command = dir;
            this.#lastDir = dir;
            this.#lastSpeed = speedX;
            this.#cooldownUntil = now + 240;     // snappy rapid same-direction flicks!
            this.#lastDirUntil = now + 720;      // protect against gentle return swing
            this.#history = [];
          }
        }
      }
    }

    return { active, mass, cx, cy, command, mask, w: MOTION_W, h: MOTION_H };
  }
}

export class Camera {
  #video = document.createElement('video');
  #worker = null;
  #stream = null;
  #connection = null;
  #timer = null;
  #reconnect = null;
  #closed = false;
  #mode = 'off';
  #generation = 0;
  #job = null;
  #id = 0;
  #lastQr = -Infinity;
  #lastMotion = -Infinity;
  #blockedUntil = -Infinity;
  #cardTracking = false;
  #motion = new MotionWaveDetector();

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
      this.onStatus('hands', 'ready');
      this.#getWorker();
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
    this.#motion.reset();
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
    this.#lastMotion = -Infinity;
    this.#cardTracking = false;
    this.#motion.reset();
  }

  prepareHands() {
    // Motion-wave detector is instant and requires zero external model downloads
    this.onStatus('hands', 'ready');
  }

  deferHands(until) {
    this.#blockedUntil = Math.max(this.#blockedUntil, until);
  }

  setCardTracking(tracking) {
    this.#cardTracking = tracking;
  }

  #getWorker() {
    if (this.#worker || this.#closed) return;
    try {
      this.#worker = new Worker(new URL('./vision-worker.js', import.meta.url), { name: 'MF QR' });
      this.#worker.addEventListener('message', event => this.#receive(event.data));
      this.#worker.addEventListener('error', event => this.#workerFailed(event.message));
    } catch (error) {
      this.onStatus('vision', 'error', String(error));
    }
  }

  #workerFailed(reason) {
    this.#worker?.terminate();
    this.#worker = null;
    this.#job = null;
    this.onStatus('vision', 'error', reason);
  }

  #receive(message) {
    if (message.signal === 'hands-ready') return;
    const job = this.#job;
    if (!job || job.id !== message.id) return;
    this.#job = null;
    if (job.generation !== this.#generation) return;
    if (message.error) {
      this.onStatus('vision', 'error', message.error);
    } else {
      this.onStatus('vision', 'ready');
      this.onSample(message);
    }
  }

  async #sample() {
    if (!this.#stream || this.#mode === 'off' || document.hidden) return;
    if (this.#video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

    const now = performance.now();

    // 1. Fast non-blocking QR scan in dedicated worker (~8x/sec, highest priority)
    if (this.#worker && !this.#job) {
      const qrInterval = this.#cardTracking ? 90 : 125;
      if (now - this.#lastQr >= qrInterval) {
        const job = { id: ++this.#id, time: now, generation: this.#generation };
        this.#job = job;
        this.#lastQr = now;
        try {
          const bitmap = await createImageBitmap(this.#video);
          if (this.#job !== job || job.generation !== this.#generation || !this.#worker) {
            bitmap.close();
            if (this.#job === job) this.#job = null;
          } else {
            this.#worker.postMessage({ ...job, kind: 'qr', frame: bitmap }, [bitmap]);
          }
        } catch (error) {
          if (this.#job === job) this.#job = null;
          this.onStatus('vision', 'error', String(error));
        }
      }
    } else if (this.#job && now - this.#job.time > WORKER_TIMEOUT_MS) {
      this.#workerFailed('The QR worker stopped responding.');
    }

    // 2. Ultra-fast zero-lag motion wave detection (~28fps, <0.3ms) — skipped when QR card is being held
    if (!this.#cardTracking && now >= this.#blockedUntil && now - this.#lastMotion >= 35) {
      this.#lastMotion = now;
      const motion = this.#motion.update(this.#video, now);
      this.onSample({ kind: 'motion', time: now, result: motion });
    }
  }

  close() {
    this.#closed = true;
    clearInterval(this.#timer);
    clearTimeout(this.#reconnect);
    this.#worker?.terminate();
    this.#worker = null;
    this.#job = null;
    this.#stream?.getTracks().forEach(track => track.stop());
    this.#stream = null;
    this.#video.srcObject = null;
  }
}
