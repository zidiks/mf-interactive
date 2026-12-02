// Adaptive One-Euro Filter (Casiez, Roussel, Vogel — CHI 2012).
// Smooths jitter aggressively when a hand/torso is still (low cutoff),
// and drops latency to near-zero during fast waves or drags (cutoff scales with velocity).

function alphaForCutoff(cutoff, dt) {
  const tau = 1 / (2 * Math.PI * Math.max(0.001, cutoff));
  return 1 / (1 + tau / Math.max(0.001, dt));
}

export class OneEuroFilter {
  #minCutoff;
  #beta;
  #dCutoff;
  #xPrev = null;
  #dxPrev = 0;

  constructor({ minCutoff = 1.5, beta = 4.0, dCutoff = 1.2 } = {}) {
    this.#minCutoff = minCutoff;
    this.#beta = beta;
    this.#dCutoff = dCutoff;
  }

  reset() {
    this.#xPrev = null;
    this.#dxPrev = 0;
  }

  filter(x, dt) {
    if (this.#xPrev === null || !Number.isFinite(dt) || dt <= 0) {
      this.#xPrev = x;
      this.#dxPrev = 0;
      return x;
    }
    const safeDt = Math.max(0.004, Math.min(0.25, dt));
    const dx = (x - this.#xPrev) / safeDt;
    const aD = alphaForCutoff(this.#dCutoff, safeDt);
    const dxHat = aD * dx + (1 - aD) * this.#dxPrev;
    const cutoff = this.#minCutoff + this.#beta * Math.abs(dxHat);
    const aX = alphaForCutoff(cutoff, safeDt);
    const xHat = aX * x + (1 - aX) * this.#xPrev;
    this.#xPrev = xHat;
    this.#dxPrev = dxHat;
    return xHat;
  }
}

export class OneEuro2D {
  #fx;
  #fy;

  constructor(opts) {
    this.#fx = new OneEuroFilter(opts);
    this.#fy = new OneEuroFilter(opts);
  }

  reset() {
    this.#fx.reset();
    this.#fy.reset();
  }

  filter(x, y, dt) {
    return {
      x: this.#fx.filter(x, dt),
      y: this.#fy.filter(y, dt),
    };
  }
}
