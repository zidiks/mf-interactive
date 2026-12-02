// Interactive split-screen Electronic Prescriptions module ("Бумажный рецепт" vs "Электронный рецепт").
// Both layers are full-viewport (100% width); a luminous blue particle divider reveals the left or right layer.
// Gesture control: show palm in center -> hold closed fist for 3 seconds (fills circular ring on divider dot)
// -> while fist stays closed, drag left/right to sweep the divider across the screen!

import { OneEuroFilter } from './filters.js';
import { RxCard3D } from './rx-card-3d.js';

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (current, target, lambda, dt) => lerp(current, target, 1 - Math.exp(-lambda * dt));

const FIST_HOLD_MS = 1200;
const FIST_GRACE_MS = 420;
const RELEASE_GRACE_MS = 320;
const OUT_OF_FRAME_GRAB_MS = 2400;
const RING_R = 26;
const RING_CIRC = 2 * Math.PI * RING_R;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export class RxCompareView {
  #root;
  #leftLayer;
  #rightLayer;
  #beamCanvas;
  #beamCtx;
  #handle;
  #ringFill;
  #card3d = null;

  #width = 1440;
  #height = 900;
  #dpr = 1;

  // Divider split position (0.06 .. 0.94) — starts on the left showing Electronic Prescription first
  #split = 0.10;
  #targetSplit = 0.10;
  #prevSplit = 0.10;
  #lastDrawnSplit = -1;

  // Hand grab FSM (palm in center -> 1.2s fist hold -> grabbed drag -> open palm release)
  #handXFilter = new OneEuroFilter({ minCutoff: 1.5, beta: 5.0 });
  #lastHandSampleAt = -Infinity;
  #palmPresent = false;
  #palmCentered = false;
  #fistStartAt = null;
  #lastFistSeenAt = -Infinity;
  #grabbed = false;
  #grabStartHandX = 0.5;
  #grabStartSplit = 0.10;
  #outOfFrameSince = null;
  #wasOutOfFrame = false;
  #releaseSince = null;
  #holdProgress = 0;
  #displayProgress = 0;

  // Pointer drag fallback for dev/testing
  #pointerDragging = false;

  // Luminous blue particles streaming along the vertical divider beam (Scrunch reference aesthetic)
  #particles = [];
  #raf = null;
  #lastFrameAt = 0;
  #resizeObserver = null;

  constructor() {
    this.#root = this.#buildDOM();
    this.#resize();
    this.#seedParticles();
    this.#syncLayout();
    this.#startLoop();
  }

  get element() {
    return this.#root;
  }

  get grabState() {
    return {
      palmPresent: this.#palmPresent,
      palmCentered: this.#palmCentered,
      grabbed: this.#grabbed,
      progress: this.#holdProgress,
    };
  }

  destroy() {
    if (this.#raf !== null) {
      cancelAnimationFrame(this.#raf);
      this.#raf = null;
    }
    this.#card3d?.destroy();
    this.#card3d = null;
    this.#resizeObserver?.disconnect();
  }

  #buildDOM() {
    const wrap = el('div', 'scene rx-scene');

    // LEFT FULL-SCREEN LAYER — Old paper prescription concept (no "До" label!)
    this.#leftLayer = el('section', 'rx-layer rx-layer-paper');
    this.#leftLayer.innerHTML = `
      <div class="rx-inner">
        <div class="rx-copy">
          <h1 class="rx-heading">Бумажный рецепт</h1>
          <p class="rx-lead">Рукописное оформление на бумажном носителе с ручной проверкой на каждом этапе отпуска.</p>
          <ul class="rx-list rx-list-paper">
            <li><span class="rx-bullet"></span>Неразборчивый почерк врача и риск неточности при отпуске</li>
            <li><span class="rx-bullet"></span>Бланк легко потерять, повредить или забыть дома</li>
            <li><span class="rx-bullet"></span>Повторный визит в поликлинику для выписки нового рецепта</li>
            <li><span class="rx-bullet"></span>Ручной ввод данных и дополнительное ожидание на кассе</li>
          </ul>
        </div>
        <div class="rx-stage-art">
          <div class="paper-sheet">
            <div class="paper-sheet-head">
              <span class="paper-ministry">МИНИСТЕРСТВО ЗДРАВООХРАНЕНИЯ</span>
              <span class="paper-form mono">ФОРМА № 1</span>
            </div>
            <div class="paper-title">РЕЦЕПТ ВРАЧА</div>
            <div class="paper-fields">
              <div class="paper-row"><span>Пациент:</span><span class="paper-hand">Иванов А. П.</span></div>
              <div class="paper-row"><span>Дата:</span><span class="paper-hand">12.04.2019</span></div>
            </div>
            <div class="paper-rx-block">
              <span class="paper-rp">Rp.:</span>
              <svg class="paper-scribble" viewBox="0 0 260 88" aria-hidden="true">
                <path d="M8 22 C 28 8, 42 32, 62 18 C 80 6, 94 28, 118 16 C 142 6, 156 26, 184 14 C 204 8, 224 22, 248 16" />
                <path d="M12 48 C 36 36, 54 58, 78 44 C 98 34, 118 54, 146 42 C 166 34, 186 52, 214 44" />
                <path d="M16 74 C 42 62, 68 82, 98 68 C 122 58, 148 76, 178 66" />
              </svg>
            </div>
            <div class="paper-stamp" aria-hidden="true">
              <span>ДЛЯ</span>
              <span>РЕЦЕПТОВ</span>
            </div>
            <div class="paper-sign">Подпись и печать врача ________________</div>
          </div>
        </div>
      </div>
    `;

    // RIGHT FULL-SCREEN LAYER — Modern electronic prescription concept (no "После" label!)
    this.#rightLayer = el('section', 'rx-layer rx-layer-digital');
    this.#rightLayer.innerHTML = `
      <div class="rx-inner">
        <div class="rx-copy">
          <h1 class="rx-heading">Электронный рецепт</h1>
          <p class="rx-lead">Единая защищённая система назначений<br>с&nbsp;мгновенным считыванием в&nbsp;каждой аптеке.</p>
          <ul class="rx-list rx-list-digital">
            <li><span class="rx-bullet"></span>Мгновенный доступ по пластиковой карте медобслуживания</li>
            <li><span class="rx-bullet"></span><span><strong class="rx-strong">Снижение розничной цены до 2%</strong> держателям карты медобслуживания*</span></li>
            <li><span class="rx-bullet"></span>Полная история рецептов без бумажных бланков и потерь</li>
            <li><span class="rx-bullet"></span>Быстрый отпуск во всех аптеках Минской области</li>
          </ul>
          <p class="rx-footnote">*Размер снижения цены не превышает торговую надбавку и не суммируется с иными предложениями.</p>
        </div>
        <div class="rx-stage-art">
          <div class="rx-card-3d-stage">
            <div class="rx-float-card rx-float-discount">
              <div class="rx-float-title">Скидка до 2%*</div>
              <div class="rx-float-sub">По карте медобслуживания</div>
              <svg class="rx-float-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="8.5" cy="8.5" r="2.2" stroke="currentColor" stroke-width="1.8" />
                <circle cx="15.5" cy="15.5" r="2.2" stroke="currentColor" stroke-width="1.8" />
                <path d="M16.5 7.5L7.5 16.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              </svg>
            </div>
            <div class="rx-float-card rx-float-issued">
              <div class="rx-float-title">649 369</div>
              <div class="rx-float-sub">ИКМО выдано населению</div>
              <svg class="rx-float-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="3" y="5.5" width="18" height="13" rx="3" stroke="currentColor" stroke-width="1.8" />
                <path d="M3 10H21" stroke="currentColor" stroke-width="1.8" />
                <path d="M7 14.5H11.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              </svg>
            </div>
          </div>
        </div>
      </div>
    `;

    const cardMount = this.#rightLayer.querySelector('.rx-card-3d-stage');
    if (cardMount) {
      this.#card3d = new RxCard3D(cardMount, './assets/art/rx-card.png');
    }

    // Full-screen canvas for luminous corporate-blue particle beam
    this.#beamCanvas = document.createElement('canvas');
    this.#beamCanvas.className = 'rx-beam-canvas';
    this.#beamCtx = this.#beamCanvas.getContext('2d');

    // Center divider handle with circular 1.5-second fist-hold progress arc
    // Hidden until a palm/hand is tracked in frame
    this.#handle = el('div', 'rx-handle');
    this.#handle.dataset.state = 'idle';
    this.#handle.innerHTML = `
      <div class="rx-handle-disc">
        <svg class="rx-handle-svg" width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
          <circle class="rx-ring-bg" cx="28" cy="28" r="${RING_R}" />
          <circle class="rx-ring-fill" cx="28" cy="28" r="${RING_R}" />
        </svg>
        <span class="rx-handle-core"></span>
      </div>
    `;
    this.#ringFill = this.#handle.querySelector('.rx-ring-fill');
    this.#ringFill.style.strokeDasharray = String(RING_CIRC);
    this.#ringFill.style.strokeDashoffset = String(RING_CIRC);

    wrap.append(this.#leftLayer, this.#rightLayer, this.#beamCanvas, this.#handle);

    // Mouse / touch drag fallback for convenient testing
    wrap.addEventListener('pointerdown', e => {
      this.#pointerDragging = true;
      this.#setSplitFromClientX(e.clientX);
      this.#syncHandleUI();
      wrap.setPointerCapture(e.pointerId);
    });
    wrap.addEventListener('pointermove', e => {
      if (!this.#pointerDragging) return;
      this.#setSplitFromClientX(e.clientX);
    });
    wrap.addEventListener('pointerup', () => {
      this.#pointerDragging = false;
      this.#syncHandleUI();
    });
    wrap.addEventListener('pointercancel', () => {
      this.#pointerDragging = false;
      this.#syncHandleUI();
    });

    this.#resizeObserver = new ResizeObserver(() => this.#resize());
    this.#resizeObserver.observe(wrap);

    return wrap;
  }

  #setSplitFromClientX(clientX) {
    const rect = this.#root.getBoundingClientRect();
    if (!rect.width) return;
    this.#targetSplit = clamp((clientX - rect.left) / rect.width, 0.06, 0.94);
  }

  nudgeSplit(delta) {
    this.#targetSplit = clamp(this.#targetSplit + delta, 0.06, 0.94);
  }

  #resize() {
    const rect = this.#root.getBoundingClientRect();
    this.#width = Math.max(320, Math.round(rect.width || window.innerWidth));
    this.#height = Math.max(320, Math.round(rect.height || window.innerHeight));
    this.#dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.#beamCanvas.width = Math.round(this.#width * this.#dpr);
    this.#beamCanvas.height = Math.round(this.#height * this.#dpr);
    this.#beamCtx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    this.#syncLayout(true);
  }

  // Called by main.js on every MediaPipe hand-grab sample (~16fps)
  handleHandSample(hands, now) {
    // Low size floor (0.024) so smaller hands (e.g. slender/female fists at distance) are never filtered out
    const visible = (hands || []).filter(h => h.size >= 0.024);
    const hand = visible.length > 0
      ? visible.reduce((best, h) => (h.size > best.size ? h : best), visible[0])
      : null;

    if (!hand) {
      this.#handXFilter.reset();
      this.#lastHandSampleAt = -Infinity;
      this.#palmPresent = false;
      this.#palmCentered = this.#grabbed;
      if (this.#grabbed) {
        // Keep grab alive for up to 2.4s if the fist leaves the camera edge while dragging!
        this.#outOfFrameSince ??= now;
        this.#wasOutOfFrame = true;
        if (now - this.#outOfFrameSince >= OUT_OF_FRAME_GRAB_MS) {
          this.#grabbed = false;
          this.#outOfFrameSince = null;
          this.#wasOutOfFrame = false;
          this.#releaseSince = null;
          this.#fistStartAt = null;
          this.#holdProgress = 0;
        }
      } else if (now - this.#lastFistSeenAt > FIST_GRACE_MS) {
        this.#fistStartAt = null;
        this.#holdProgress = 0;
      }
      this.#syncHandleUI();
      return this.grabState;
    }

    const dt = this.#lastHandSampleAt > 0 ? Math.max(0.012, (now - this.#lastHandSampleAt) / 1000) : 0.033;
    this.#lastHandSampleAt = now;
    const smoothHandX = this.#handXFilter.filter(hand.x, dt);

    this.#palmPresent = true;
    const ext = hand.extendedCount ?? 4;
    const isFist = ((hand.fist ?? 0) >= 0.34 || ext <= 1) && (hand.open ?? 0) < 0.45;
    // Hysteresis while grabbed: only release when the user deliberately opens their palm!
    const isOpenRelease = (hand.open ?? 0) >= 0.46 || (ext >= 3 && (hand.fist ?? 0) < 0.30);
    const inCenter = smoothHandX >= 0.18 && smoothHandX <= 0.82 && hand.y >= 0.12 && hand.y <= 0.88;
    this.#palmCentered = inCenter || this.#grabbed;

    if (this.#grabbed) {
      this.#outOfFrameSince = null;
      if (!isOpenRelease) {
        this.#releaseSince = null;
        this.#lastFistSeenAt = now;
        // If fist re-entered the frame after going off-edge, re-anchor smoothly with zero jump!
        if (this.#wasOutOfFrame) {
          this.#grabStartHandX = smoothHandX;
          this.#grabStartSplit = this.#split;
          this.#wasOutOfFrame = false;
        }
        const deltaX = (smoothHandX - this.#grabStartHandX) * 2.65;
        this.#targetSplit = clamp(this.#grabStartSplit + deltaX, 0.06, 0.94);
      } else {
        this.#releaseSince ??= now;
        if (now - this.#releaseSince >= RELEASE_GRACE_MS) {
          // Deliberate open palm -> release divider cleanly right where it is
          this.#grabbed = false;
          this.#outOfFrameSince = null;
          this.#wasOutOfFrame = false;
          this.#releaseSince = null;
          this.#fistStartAt = null;
          this.#holdProgress = 0;
        }
      }
      this.#syncHandleUI();
      return this.grabState;
    }

    // Not grabbed yet: require hand in center + closed fist held steadily for 1.2 seconds
    if (inCenter && isFist) {
      this.#lastFistSeenAt = now;
      this.#fistStartAt ??= now;
      this.#holdProgress = clamp((now - this.#fistStartAt) / FIST_HOLD_MS, 0, 1);
      if (this.#holdProgress >= 1) {
        this.#grabbed = true;
        this.#grabStartHandX = smoothHandX;
        this.#grabStartSplit = this.#split;
        this.#outOfFrameSince = null;
        this.#wasOutOfFrame = false;
        this.#releaseSince = null;
      }
    } else if (now - this.#lastFistSeenAt > FIST_GRACE_MS) {
      this.#fistStartAt = null;
      this.#holdProgress = 0;
    }

    this.#syncHandleUI();
    return this.grabState;
  }

  #syncHandleUI() {
    const state = this.#grabbed || this.#pointerDragging
      ? 'grabbed'
      : this.#holdProgress > 0.01
        ? 'holding'
        : this.#palmCentered
          ? 'ready'
          : 'idle';

    if (this.#handle.dataset.state !== state) {
      this.#handle.dataset.state = state;
    }

    const prog = this.#grabbed ? 1 : this.#holdProgress;
    this.#ringFill.style.strokeDashoffset = (RING_CIRC * (1 - prog)).toFixed(2);
  }

  #syncLayout(force = false) {
    if (!force && Math.abs(this.#split - this.#lastDrawnSplit) < 0.00008) return;
    this.#lastDrawnSplit = this.#split;
    const pct = (this.#split * 100).toFixed(3) + '%';
    const invPct = ((1 - this.#split) * 100).toFixed(3) + '%';
    // Both layers stay full-viewport size; clip-path cleanly slices left vs. right at #split!
    this.#leftLayer.style.clipPath = `inset(0 ${invPct} 0 0)`;
    this.#rightLayer.style.clipPath = `inset(0 0 0 ${pct})`;
    const xPx = this.#split * this.#width;
    this.#handle.style.transform = `translate3d(${xPx.toFixed(1)}px, ${(this.#height * 0.5).toFixed(1)}px, 0)`;
  }

  #seedParticles() {
    this.#particles = [];
    for (let i = 0; i < 95; i++) {
      this.#particles.push(this.#makeParticle(true));
    }
  }

  #makeParticle(randomLife = false) {
    const side = Math.random() < 0.5 ? -1 : 1;
    return {
      offsetX: side * (Math.random() * 14),
      y: Math.random() * this.#height,
      vx: side * (16 + Math.random() * 54),
      vy: (Math.random() - 0.5) * 28,
      size: 1.6 + Math.random() * 2.8,
      life: randomLife ? Math.random() : 1,
      decay: 0.45 + Math.random() * 0.75,
      bright: Math.random() > 0.45,
    };
  }

  #startLoop() {
    this.#lastFrameAt = performance.now();
    const tick = now => {
      this.#raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - this.#lastFrameAt) / 1000);
      this.#lastFrameAt = now;

      this.#prevSplit = this.#split;
      this.#split = damp(this.#split, this.#targetSplit, this.#grabbed || this.#pointerDragging ? 15 : 9, dt);
      this.#syncLayout();

      // Smooth 60fps progress arc interpolation while holding fist
      const targetProg = this.#grabbed ? 1 : this.#holdProgress;
      if (Math.abs(targetProg - this.#displayProgress) > 0.002) {
        this.#displayProgress = damp(this.#displayProgress, targetProg, 18, dt);
        this.#ringFill.style.strokeDashoffset = (RING_CIRC * (1 - this.#displayProgress)).toFixed(2);
      }

      this.#renderBeam(dt);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  #renderBeam(dt) {
    const ctx = this.#beamCtx;
    const w = this.#width;
    const h = this.#height;
    const x = this.#split * w;
    const velocity = Math.abs(this.#split - this.#prevSplit) / Math.max(0.008, dt);
    const energy = clamp(0.45 + velocity * 2.2 + (this.#grabbed ? 0.35 : 0) + this.#holdProgress * 0.3, 0.45, 1.4);

    ctx.clearRect(0, 0, w, h);

    // 1. Soft luminous vertical scanner aura (Scrunch aesthetic in Minfarm corporate blue)
    const auraW = 46 * energy;
    const aura = ctx.createLinearGradient(x - auraW, 0, x + auraW, 0);
    aura.addColorStop(0, 'rgba(56, 163, 232, 0)');
    aura.addColorStop(0.35, `rgba(56, 163, 232, ${(0.12 * energy).toFixed(3)})`);
    aura.addColorStop(0.5, `rgba(11, 132, 200, ${(0.34 * energy).toFixed(3)})`);
    aura.addColorStop(0.65, `rgba(56, 163, 232, ${(0.12 * energy).toFixed(3)})`);
    aura.addColorStop(1, 'rgba(56, 163, 232, 0)');
    ctx.fillStyle = aura;
    ctx.fillRect(x - auraW, 0, auraW * 2, h);

    // 2. Razor-sharp vertical core divider line
    const core = ctx.createLinearGradient(0, 0, 0, h);
    core.addColorStop(0, 'rgba(0, 90, 161, 0.18)');
    core.addColorStop(0.15, 'rgba(0, 90, 161, 0.85)');
    core.addColorStop(0.5, '#38a3e8');
    core.addColorStop(0.85, 'rgba(0, 90, 161, 0.85)');
    core.addColorStop(1, 'rgba(0, 90, 161, 0.18)');
    ctx.fillStyle = core;
    ctx.fillRect(x - 1.25, 0, 2.5, h);

    // 3. Streaming digital blue/ice particles drifting off the scanning beam
    for (let i = 0; i < this.#particles.length; i++) {
      const p = this.#particles[i];
      p.offsetX += p.vx * dt * (0.7 + energy * 0.6);
      p.y += p.vy * dt;
      p.life -= p.decay * dt;
      if (p.life <= 0 || p.y < 0 || p.y > h) {
        this.#particles[i] = this.#makeParticle(false);
        continue;
      }
      const alpha = Math.sin(p.life * Math.PI) * (p.bright ? 0.78 : 0.45);
      ctx.fillStyle = p.bright
        ? `rgba(11, 132, 200, ${alpha.toFixed(3)})`
        : `rgba(56, 163, 232, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x + p.offsetX, p.y, p.size * (0.5 + 0.5 * p.life), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
