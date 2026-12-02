const HOLD_MS = 500;
const MAX_GAP_MS = 420;
const ARM_MS = 2300;
const RELEASE_MS = 200;
const MIN_PALM = 0.042;
const POSITION_EPSILON = 0.075;
const OPEN_PALM_SCORE = 0.55;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function inActiveArea(hand) {
  return hand.size >= MIN_PALM &&
    hand.x > 0.02 && hand.x < 0.98 && hand.y > 0.02 && hand.y < 0.98;
}

function sameHand(previous, current) {
  const ratio = current.size / previous.size;
  const maximumStep = Math.min(0.32, Math.max(0.25, previous.size * 1.4));
  return ratio > 0.62 && ratio < 1.6 && distance(previous, current) < maximumStep;
}

function direction(origin, hand) {
  const x = hand.x - origin.x;
  const y = hand.y - origin.y;
  const horizontal = Math.abs(x);
  const vertical = Math.abs(y);
  const threshold = Math.max(0.17, Math.min(0.23, origin.size * 0.85));

  if (horizontal >= threshold && horizontal >= vertical * 1.4) return x < 0 ? 'left' : 'right';
  if (vertical >= threshold && vertical >= horizontal * 1.4) return y < 0 ? 'up' : 'down';
  return null;
}

function palmScore(landmarks, score) {
  if (score >= 0.65 || score < OPEN_PALM_SCORE) return score;
  const fingers = [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]];
  const extended = fingers.filter(([base, joint, end]) =>
    distance(landmarks[base], landmarks[end]) > distance(landmarks[base], landmarks[joint]) * 1.55 &&
    distance(landmarks[0], landmarks[end]) > distance(landmarks[0], landmarks[joint])
  );
  return extended.length >= 3 ? score : 0;
}

function isFistGeometry(landmarks) {
  const fingers = [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]];
  const curled = fingers.filter(([base, joint, end]) =>
    distance(landmarks[0], landmarks[end]) < distance(landmarks[0], landmarks[joint]) * 1.16 ||
    distance(landmarks[base], landmarks[end]) < distance(landmarks[base], landmarks[joint]) * 1.32
  );
  return curled.length >= 3;
}

function countExtendedFingers(landmarks) {
  const fingers = [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]];
  return fingers.filter(([base, joint, end]) =>
    distance(landmarks[0], landmarks[end]) > distance(landmarks[0], landmarks[joint]) * 1.22 &&
    distance(landmarks[base], landmarks[end]) > distance(landmarks[base], landmarks[joint]) * 1.52
  ).length;
}

function isThumbUpGeometry(landmarks, size) {
  if (!isFistGeometry(landmarks)) return false;
  const thumbTip = landmarks[4];
  const thumbIp = landmarks[3];
  const thumbMcp = landmarks[2];
  const indexBase = landmarks[5];
  const littleBase = landmarks[17];
  // Thumb points clearly upward above its own joints and above the curled fingers
  const thumbPointingUp =
    thumbTip.y < thumbIp.y - size * 0.14 &&
    thumbIp.y < thumbMcp.y &&
    thumbTip.y < Math.min(indexBase.y, littleBase.y) - size * 0.22;
  return thumbPointingUp;
}

export function summarizeHands(result) {
  return result.landmarks.map((landmarks, index) => {
    const wrist = landmarks[0];
    const thumbTip = landmarks[4];
    const indexBase = landmarks[5];
    const indexTip = landmarks[8];
    const middleBase = landmarks[9];
    const ringBase = landmarks[13];
    const littleBase = landmarks[17];
    const palm = [wrist, indexBase, middleBase, ringBase, littleBase];
    const x = palm.reduce((total, point) => total + point.x, 0) / palm.length;
    const y = palm.reduce((total, point) => total + point.y, 0) / palm.length;
    const size = Math.max(distance(indexBase, littleBase), distance(wrist, middleBase));
    const list = result.gestures[index] || [];
    const openRaw = list.find(item => item.categoryName === 'Open_Palm')?.score ?? 0;
    const fistRaw = list.find(item => item.categoryName === 'Closed_Fist')?.score ?? 0;
    const thumbUpRaw = list.find(item => item.categoryName === 'Thumb_Up')?.score ?? 0;
    const pointRaw = list.find(item => item.categoryName === 'Pointing_Up')?.score ?? 0;
    const open = palmScore(landmarks, openRaw);
    const extendedCount = countExtendedFingers(landmarks);
    const thumbUp = thumbUpRaw >= 0.45 ? thumbUpRaw : (isThumbUpGeometry(landmarks, size) ? 0.65 : 0);
    const fist = thumbUp >= 0.45
      ? 0
      : (fistRaw >= 0.36 ? Math.max(fistRaw, 0.56) : (isFistGeometry(landmarks) ? 0.62 : 0));
    const pinchDist = size > 0.001 ? distance(thumbTip, indexTip) / size : 1;

    // Aim point: blend index tip & palm center so cursor stays steady even during pinch
    const aimX = 1 - (indexTip.x * 0.58 + x * 0.42);
    const aimY = indexTip.y * 0.58 + y * 0.42;

    return {
      x: 1 - x,
      y,
      aimX,
      aimY,
      size,
      open,
      fist,
      thumbUp,
      extendedCount,
      point: pointRaw,
      pinch: pinchDist,
      points: landmarks.map(point => [1 - point.x, point.y]),
    };
  });
}

// Fast, accurate interactive gesture engine for magnetic cursor + pinch select + fast swipes + fist back
export class GestureEngine {
  #smoothX = null;
  #smoothY = null;
  #history = [];
  #pinching = false;
  #pinchSince = 0;
  #pinchFired = false;
  #lastPinchAt = -Infinity;
  #fistSince = 0;
  #fistFired = false;
  #swipeCooldownUntil = -Infinity;
  #lastSeenAt = -Infinity;
  #lastHand = null;

  constructor({ width = 1440, height = 900 } = {}) {
    this.width = width;
    this.height = height;
  }

  reset() {
    this.#smoothX = null;
    this.#smoothY = null;
    this.#history = [];
    this.#pinching = false;
    this.#pinchSince = 0;
    this.#pinchFired = false;
    this.#fistSince = 0;
    this.#fistFired = false;
    this.#lastSeenAt = -Infinity;
    this.#lastHand = null;
  }

  update(hands, now) {
    const visible = (hands || []).filter(inActiveArea);
    // Pick the closest (largest) hand in the active zone so bystanders don't cancel tracking
    const hand = visible.length > 0
      ? visible.reduce((best, h) => (h.size > best.size ? h : best), visible[0])
      : null;

    if (!hand) {
      if (now - this.#lastSeenAt > 360) this.reset();
      return {
        present: false,
        hand: null,
        cursor: null,
        mode: 'idle',
        pinching: false,
        backProgress: 0,
        command: null,
      };
    }

    if (now - this.#lastSeenAt > 460) {
      this.#history = [];
      this.#fistSince = 0;
      this.#fistFired = false;
    }
    this.#lastSeenAt = now;
    this.#lastHand = hand;

    // 1. Adaptive cursor smoothing (maps inner active frame [0.14..0.86] to full stage)
    const normX = clamp(((hand.aimX ?? hand.x) - 0.14) / 0.72, 0, 1);
    const normY = clamp(((hand.aimY ?? hand.y) - 0.14) / 0.72, 0, 1);
    const targetX = normX * this.width;
    const targetY = normY * this.height;

    if (this.#smoothX === null) {
      this.#smoothX = targetX;
      this.#smoothY = targetY;
    } else {
      const move = Math.hypot(targetX - this.#smoothX, targetY - this.#smoothY);
      // Responsive when moving fast, rock-steady when hovering
      const alpha = clamp(0.18 + (move / 160) * 0.52, 0.18, 0.74);
      this.#smoothX += (targetX - this.#smoothX) * alpha;
      this.#smoothY += (targetY - this.#smoothY) * alpha;
    }

    // 2. Pinch detection with hysteresis (thumb-index tip distance)
    let command = null;
    const pinchValue = hand.pinch ?? 1;
    const isFist = (hand.fist ?? 0) >= 0.55 && (hand.open ?? 0) < 0.4;

    if (!isFist) {
      if (!this.#pinching && pinchValue < 0.36) {
        this.#pinching = true;
        this.#pinchSince = now;
        this.#pinchFired = false;
      } else if (this.#pinching && pinchValue > 0.48) {
        this.#pinching = false;
        this.#pinchFired = false;
      }
    } else {
      this.#pinching = false;
      this.#pinchFired = false;
    }

    if (this.#pinching && !this.#pinchFired && now - this.#pinchSince >= 80 && now - this.#lastPinchAt >= 420) {
      this.#pinchFired = true;
      this.#lastPinchAt = now;
      command = 'select';
    }

    // 3. Fist hold -> Back / zoom out (360ms hold with smooth progress ring)
    let backProgress = 0;
    if (isFist) {
      if (!this.#fistSince) this.#fistSince = now;
      backProgress = clamp((now - this.#fistSince) / 360, 0, 1);
      if (backProgress >= 1 && !this.#fistFired) {
        this.#fistFired = true;
        command = 'back';
      }
    } else {
      this.#fistSince = 0;
      this.#fistFired = false;
    }

    // 4. Fast velocity-based directional wave/swipe — works even when hand is edge-on / side-profile!
    this.#history.push({ x: hand.x, y: hand.y, size: hand.size, t: now });
    while (this.#history.length > 1 && now - this.#history[0].t > 280) {
      this.#history.shift();
    }

    // Check swipe BEFORE blocking on fist/pinch because an edge-on waving hand often looks curled from the side
    let movingFast = false;
    if (this.#history.length >= 2) {
      const oldest = this.#history[0];
      const dt = (now - oldest.t) / 1000;
      if (dt >= 0.05) {
        const dx = hand.x - oldest.x;
        const dy = hand.y - oldest.y;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        const speedX = absX / dt;
        const speedY = absY / dt;
        movingFast = speedX > 0.35 || speedY > 0.35;

        if (!command && now >= this.#swipeCooldownUntil) {
          const minDisp = Math.max(0.11, Math.min(0.18, oldest.size * 0.75));
          if (absX >= minDisp && speedX >= 0.45 && absX >= absY * 1.35) {
            command = dx < 0 ? 'left' : 'right';
            this.#swipeCooldownUntil = now + 580;
            this.#history = [];
            this.#fistSince = 0;
            this.#fistFired = false;
          } else if (absY >= minDisp && dy < 0 && speedY >= 0.55 && absY >= absX * 1.45) {
            command = 'up';
            this.#swipeCooldownUntil = now + 620;
            this.#history = [];
            this.#fistSince = 0;
            this.#fistFired = false;
          }
        }
      }
    }

    // Cancel accidental fist-hold if hand is actively waving
    if (movingFast && command !== 'back') {
      this.#fistSince = 0;
      this.#fistFired = false;
      backProgress = 0;
    }

    const mode = command && (command === 'left' || command === 'right' || command === 'up')
      ? 'swipe'
      : isFist
        ? 'fist'
        : this.#pinching
          ? 'pinch'
          : 'point';

    return {
      present: true,
      hand,
      cursor: { x: this.#smoothX, y: this.#smoothY },
      mode,
      pinching: this.#pinching,
      backProgress,
      command,
      normX,
    };
  }
}

// Legacy SwipeTracker preserved for compatibility and unit tests
export class SwipeTracker {
  #phase = 'idle';
  #origin = null;
  #previous = null;
  #since = 0;
  #lastAt = -Infinity;
  #releaseSince = null;

  get armed() {
    return this.#phase === 'armed';
  }

  get preview() {
    return this.armed || this.#phase === 'holding' ? this.#previous : null;
  }

  get progress() {
    if (this.armed) return 1;
    return this.#phase === 'holding' ? Math.min(1, (this.#lastAt - this.#since) / HOLD_MS) : 0;
  }

  reset() {
    this.#phase = 'idle';
    this.#origin = null;
    this.#previous = null;
    this.#lastAt = -Infinity;
    this.#releaseSince = null;
  }

  update(hands, now) {
    const visible = hands.filter(inActiveArea);
    const hand = visible.length === 1 ? visible[0] : null;
    if (this.#phase === 'release') {
      if (!hand || hand.open < OPEN_PALM_SCORE) {
        this.#releaseSince ??= now;
        if (now - this.#releaseSince >= RELEASE_MS) this.reset();
      } else {
        this.#releaseSince = null;
      }
      return null;
    }

    if (!hand) {
      this.reset();
      return null;
    }
    if (now - this.#lastAt > MAX_GAP_MS || (this.#previous && !sameHand(this.#previous, hand))) this.reset();
    this.#lastAt = now;
    this.#previous = hand;

    if (this.#phase === 'armed') {
      if (now - this.#since > ARM_MS) {
        this.#phase = 'release';
        return null;
      }

      const swipe = direction(this.#origin, hand);
      if (swipe) this.#phase = 'release';
      return swipe;
    }

    if (hand.open < OPEN_PALM_SCORE) {
      this.#phase = 'idle';
      return null;
    }
    if (this.#phase === 'idle' || distance(this.#origin, hand) > POSITION_EPSILON) {
      this.#origin = hand;
      this.#since = now;
      this.#phase = 'holding';
      return null;
    }
    if (now - this.#since >= HOLD_MS) {
      this.#phase = 'armed';
      this.#origin = hand;
      this.#since = now;
    }
    return null;
  }
}
