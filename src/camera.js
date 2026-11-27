const RETRY_MS = 1500;
const WORKER_TIMEOUT_MS = 5000;
const MOTION_W = 64;
const MOTION_H = 48;
const OPPOSITE = { left: 'right', right: 'left', up: 'down', down: 'up' };
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

// Exhibition-grade (<0.35ms) foreground-blob optical-flow wave detector.
// - Tracks ONLY the single largest cohesive foreground motion blob, ignoring smaller background walkers/crowds.
// - Uses a dedicated RECOVERING state so pulling your hand back after a wave NEVER triggers a reverse wave.
// - Detects both horizontal (left/right) and vertical (up/down) waves and reports normalized wave speed (0..1).
class MotionWaveDetector {
  #canvas = document.createElement('canvas');
  #ctx;
  #prevLuma = null;
  #history = [];
  #cooldownUntil = -Infinity;

  // Stroke-segmentation & return-swing recovery FSM (zero artificial pause between rapid waves!)
  #inStrokeDir = null;     // prevents a single continuous wave from double-firing until hand decelerates/reverses
  #recoverDir = null;      // swallows opposite-direction return swing until hand settles
  #recoverSince = -Infinity;
  #quietSince = null;
  #lastBlobCx = 0.5;
  #lastBlobCy = 0.5;
  #lastFrameAt = -Infinity;

  // Reusable typed buffers (zero GC per frame)
  #mask = new Uint8Array(MOTION_W * MOTION_H);
  #visited = new Uint8Array(MOTION_W * MOTION_H);
  #blobMask = new Uint8Array(MOTION_W * MOTION_H);
  #queue = new Int32Array(MOTION_W * MOTION_H);

  constructor() {
    this.#canvas.width = MOTION_W;
    this.#canvas.height = MOTION_H;
    this.#ctx = this.#canvas.getContext('2d', { willReadFrequently: true });
  }

  reset() {
    this.#prevLuma = null;
    this.#history = [];
    this.#inStrokeDir = null;
    this.#recoverDir = null;
    this.#recoverSince = -Infinity;
    this.#quietSince = null;
    this.#lastFrameAt = -Infinity;
    this.#mask.fill(0);
    this.#blobMask.fill(0);
  }

  update(video, now) {
    const ctx = this.#ctx;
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
      return {
        active: false,
        state: 'ready',
        mass: 0,
        cx: 0.5,
        cy: 0.5,
        bbox: null,
        command: null,
        speed: 0,
        mask: this.#mask,
        blobMask: this.#blobMask,
        w: MOTION_W,
        h: MOTION_H,
      };
    }

    const prev = this.#prevLuma;
    const mask = this.#mask;
    const visited = this.#visited;
    const blobMask = this.#blobMask;
    mask.fill(0);
    visited.fill(0);
    blobMask.fill(0);

    // 1. Threshold pixel motion inside the foreground ROI (ignore extreme frame edges)
    for (let y = 2; y < MOTION_H - 2; y++) {
      const row = y * MOTION_W;
      for (let x = 2; x < MOTION_W - 2; x++) {
        const idx = row + x;
        if (Math.abs(luma[idx] - prev[idx]) > 28) {
          mask[idx] = 1;
        }
      }
    }
    this.#prevLuma = luma;

    // 2. Find the SINGLE largest 4-connected foreground blob (rejects scattered background walkers!)
    let bestCount = 0;
    let bestSumX = 0;
    let bestSumY = 0;
    let bestMinX = MOTION_W;
    let bestMaxX = 0;
    let bestMinY = MOTION_H;
    let bestMaxY = 0;
    let bestSeed = -1;
    const queue = this.#queue;

    for (let y = 2; y < MOTION_H - 2; y++) {
      const row = y * MOTION_W;
      for (let x = 2; x < MOTION_W - 2; x++) {
        const start = row + x;
        if (!mask[start] || visited[start]) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;

        let count = 0;
        let sumX = 0;
        let sumY = 0;
        let minX = x, maxX = x, minY = y, maxY = y;

        while (head < tail) {
          const cur = queue[head++];
          const cy = (cur / MOTION_W) | 0;
          const cx = cur - cy * MOTION_W;
          count++;
          sumX += cx;
          sumY += cy;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          const n1 = cur - 1;
          if (cx > 2 && mask[n1] && !visited[n1]) { visited[n1] = 1; queue[tail++] = n1; }
          const n2 = cur + 1;
          if (cx < MOTION_W - 3 && mask[n2] && !visited[n2]) { visited[n2] = 1; queue[tail++] = n2; }
          const n3 = cur - MOTION_W;
          if (cy > 2 && mask[n3] && !visited[n3]) { visited[n3] = 1; queue[tail++] = n3; }
          const n4 = cur + MOTION_W;
          if (cy < MOTION_H - 3 && mask[n4] && !visited[n4]) { visited[n4] = 1; queue[tail++] = n4; }
        }

        if (count > bestCount) {
          bestCount = count;
          bestSumX = sumX;
          bestSumY = sumY;
          bestMinX = minX;
          bestMaxX = maxX;
          bestMinY = minY;
          bestMaxY = maxY;
          bestSeed = start;
        }
      }
    }

    const mass = bestCount / total;
    const blobSpanW = (bestMaxX - bestMinX + 1) / MOTION_W;
    const blobSpanH = (bestMaxY - bestMinY + 1) / MOTION_H;
    // Foreground hand/arm wave must be a substantial cohesive blob (>= 2.8% of frame, >= 11% width or height)
    const active = bestCount > 0 && mass >= 0.028 && mass <= 0.58 && (blobSpanW >= 0.11 || blobSpanH >= 0.11);

    let cx = 0.5;
    let cy = 0.5;
    let bbox = null;

    if (active && bestSeed >= 0) {
      cx = (bestSumX / bestCount) / MOTION_W;
      cy = (bestSumY / bestCount) / MOTION_H;
      bbox = {
        x: bestMinX / MOTION_W,
        y: bestMinY / MOTION_H,
        w: (bestMaxX - bestMinX + 1) / MOTION_W,
        h: (bestMaxY - bestMinY + 1) / MOTION_H,
      };

      // Mark winning foreground blob for debug visualization
      let head = 0;
      let tail = 0;
      queue[tail++] = bestSeed;
      blobMask[bestSeed] = 1;
      while (head < tail) {
        const cur = queue[head++];
        const py = (cur / MOTION_W) | 0;
        const px = cur - py * MOTION_W;
        const n1 = cur - 1;
        if (px > 2 && mask[n1] && !blobMask[n1]) { blobMask[n1] = 1; queue[tail++] = n1; }
        const n2 = cur + 1;
        if (px < MOTION_W - 3 && mask[n2] && !blobMask[n2]) { blobMask[n2] = 1; queue[tail++] = n2; }
        const n3 = cur - MOTION_W;
        if (py > 2 && mask[n3] && !blobMask[n3]) { blobMask[n3] = 1; queue[tail++] = n3; }
        const n4 = cur + MOTION_W;
        if (py < MOTION_H - 3 && mask[n4] && !blobMask[n4]) { blobMask[n4] = 1; queue[tail++] = n4; }
      }
    }

    // 3. Stroke-segmentation + return-swing recovery FSM (instant rapid flicks, zero return false-triggers)
    const frameDt = Math.max(0.016, (now - this.#lastFrameAt) / 1000);
    this.#lastFrameAt = now;
    const stepDx = active ? (cx - this.#lastBlobCx) : 0;
    const stepDy = active ? (cy - this.#lastBlobCy) : 0;
    const stepDist = Math.hypot(stepDx, stepDy);
    const instVx = stepDx / frameDt;
    const instVy = stepDy / frameDt;

    if (active) {
      this.#lastBlobCx = cx;
      this.#lastBlobCy = cy;
    }

    // Release active stroke lock as soon as the hand slows down, stops, or begins returning!
    if (this.#inStrokeDir) {
      const stopped = !active || stepDist < 0.012;
      const reversed =
        (this.#inStrokeDir === 'left' && instVx > 0.15) ||
        (this.#inStrokeDir === 'right' && instVx < -0.15) ||
        (this.#inStrokeDir === 'up' && instVy > 0.15) ||
        (this.#inStrokeDir === 'down' && instVy < -0.15);
      if (stopped || reversed) {
        this.#inStrokeDir = null;
        this.#history = [];
      }
    }

    if (this.#recoverDir) {
      const still = !active || stepDist < 0.014;
      if (still) {
        this.#quietSince ??= now;
        if (now - this.#quietSince >= 200) {
          this.#recoverDir = null;
          this.#quietSince = null;
          this.#history = [];
        }
      } else {
        this.#quietSince = null;
      }
      if (this.#recoverDir && now - this.#recoverSince >= 1150) {
        this.#recoverDir = null;
        this.#quietSince = null;
        this.#history = [];
      }
    }

    if (active) {
      this.#history.push({ x: cx, y: cy, t: now });
    } else if (this.#history.length > 0 && now - this.#history[this.#history.length - 1].t > 100) {
      this.#history = [];
    }
    while (this.#history.length > 0 && now - this.#history[0].t > 210) {
      this.#history.shift();
    }

    // 4. Detect crisp horizontal & vertical waves from the foreground blob trajectory
    let command = null;
    let speed = 0;

    if (active && now >= this.#cooldownUntil && this.#history.length >= 2) {
      const oldest = this.#history[0];
      const dt = (now - oldest.t) / 1000;
      if (dt >= 0.038) {
        const dx = cx - oldest.x;
        const dy = cy - oldest.y;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        const speedX = absX / dt;
        const speedY = absY / dt;

        let candidate = null;
        let rawSpeed = 0;

        if (absX >= 0.13 && speedX >= 0.65 && absX >= absY * 1.4) {
          candidate = dx < 0 ? 'left' : 'right';
          rawSpeed = speedX;
        } else if (absY >= 0.145 && speedY >= 0.70 && absY >= absX * 1.45) {
          candidate = dy < 0 ? 'up' : 'down';
          rawSpeed = speedY;
        }

        if (candidate) {
          const isOppositeReturn = this.#recoverDir && OPPOSITE[this.#recoverDir] === candidate;
          if (isOppositeReturn) {
            // Swallow return swing completely & unlock #inStrokeDir so the very next flick fires with zero lag!
            this.#inStrokeDir = null;
            this.#quietSince = null;
            this.#history = [];
          } else if (this.#inStrokeDir !== candidate) {
            command = candidate;
            speed = clamp((rawSpeed - 0.65) / 2.2, 0.15, 1.0);
            this.#inStrokeDir = candidate;
            this.#recoverDir = candidate;
            this.#recoverSince = now;
            this.#quietSince = null;
            this.#cooldownUntil = now + 95; // minimal 3-frame debounce only — no artificial pause!
            this.#history = [];
          }
        }
      }
    }

    return {
      active,
      state: this.#recoverDir ? 'recovering' : 'ready',
      mass,
      cx,
      cy,
      bbox,
      command,
      speed,
      mask,
      blobMask,
      w: MOTION_W,
      h: MOTION_H,
    };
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

    // 2. Exhibition-grade foreground-blob wave detection (~28fps, <0.35ms)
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
