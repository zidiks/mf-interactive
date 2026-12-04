// Half-screen Wheel of Fortune module in editorial Minfarm corporate-blue style.
// Triggered by horizontal wave gestures (left/right), where wave speed controls initial spin energy.
// Winning prize is selected fairly at random; gestures are ignored while spinning.

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const lerp = (a, b, t) => a + (b - a) * t;

const PRIZES = {
  super: { id: 'super', label: 'Суперприз', short: 'СУПЕРПРИЗ', weight: 0, fill: '#f5b82e', ink: '#4a2500', accent: true },
  candy: { id: 'candy', label: 'Конфеты', short: 'КОНФЕТЫ', weight: 0.40, fill: '#ffffff', ink: '#1e293b', accent: false },
  pen: { id: 'pen', label: 'Ручка', short: 'РУЧКА', weight: 0.35, fill: '#eaf4fc', ink: '#005aa1', accent: false },
  notepad: { id: 'notepad', label: 'Блокнот', short: 'БЛОКНОТ', weight: 0.15, fill: '#d4e8f9', ink: '#004885', accent: false },
  notebook: { id: 'notebook', label: 'Записная книжка', short: 'ЗАПИСНАЯ КНИЖКА', weight: 0.10, fill: '#c2dff7', ink: '#003e73', accent: false },
};

const WINNABLE_PRIZES = [PRIZES.candy, PRIZES.pen, PRIZES.notepad, PRIZES.notebook];

// 12-sector layout: 2 opposite Суперприз sectors (indices 0 & 6); every winnable prize has
// BOTH a sector adjacent to Суперприз AND at least one sector far from Суперприз.
const SECTORS = [
  PRIZES.super,    // 0
  PRIZES.candy,    // 1  (adjacent to super 0)
  PRIZES.pen,      // 2  (far)
  PRIZES.notepad,  // 3  (far)
  PRIZES.candy,    // 4  (far)
  PRIZES.pen,      // 5  (adjacent to super 6)
  PRIZES.super,    // 6
  PRIZES.notepad,  // 7  (adjacent to super 6)
  PRIZES.candy,    // 8  (far)
  PRIZES.pen,      // 9  (far)
  PRIZES.notebook, // 10 (far)
  PRIZES.notebook, // 11 (adjacent to super 0)
];
const SECTOR_COUNT = SECTORS.length;
const SECTOR_ANGLE = (Math.PI * 2) / SECTOR_COUNT;

function pickWeightedPrize() {
  let r = randomUniform();
  for (const prize of WINNABLE_PRIZES) {
    r -= prize.weight;
    if (r <= 0) return prize;
  }
  return WINNABLE_PRIZES[0];
}

// Returns direction (-1 or +1) toward an adjacent Суперприз sector if one borders `idx`, else 0
function adjacentSuperSide(idx) {
  const prev = (idx - 1 + SECTOR_COUNT) % SECTOR_COUNT;
  const next = (idx + 1) % SECTOR_COUNT;
  if (SECTORS[prev].id === 'super') return -1;
  if (SECTORS[next].id === 'super') return 1;
  return 0;
}

function randomUniform() {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 0x100000000;
  }
  return Math.random();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

// Lightweight Web Audio synth for crisp casino peg ticks & warm victory chord (zero external files)
class WheelAudio {
  #ctx = null;

  #ensure() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      this.#ctx ??= new Ctx();
      if (this.#ctx.state === 'suspended') this.#ctx.resume().catch(() => {});
      return this.#ctx;
    } catch {
      return null;
    }
  }

  tick(intensity = 0.6) {
    const ctx = this.#ensure();
    if (!ctx || ctx.state !== 'running') return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(720 + intensity * 380, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.032);
      gain.gain.setValueAtTime(0.06 * (0.4 + intensity * 0.6), now);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.038);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.04);
    } catch {}
  }

  win() {
    const ctx = this.#ensure();
    if (!ctx || ctx.state !== 'running') return;
    try {
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 - E5 - G5 - C6 bright triad arpeggio
      notes.forEach((freq, i) => {
        const t0 = now + i * 0.075;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0);
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.linearRampToValueAtTime(0.09, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.85);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.9);
      });
    } catch {}
  }
}

export class FortuneWheelView {
  #root;
  #canvas;
  #ctx;
  #resultBox;
  #resultTitle;
  #width = 1440;
  #height = 900;
  #dpr = 1;
  #audio = new WheelAudio();

  // Wheel rotation & spin physics
  #angle = 0; // radians; 0 aligns sector 0 center at 12 o'clock (-PI/2)
  #spinning = false;
  #spinStartAt = 0;
  #spinDuration = 0;
  #spinStartAngle = 0;
  #spinTargetAngle = 0;
  #pendingPrize = null;
  #winningSectorIndex = -1;
  #winAt = -Infinity;
  #lockedUntil = 0;
  #superFirstPending = false;

  // Pointer peg-tick deflection & marquee bulb runner
  #lastSectorIdx = 0;
  #pointerKick = 0;
  #bulbRunner = 0;

  // Dopamine celebration effects
  #particles = [];
  #shockwaves = [];
  #secondBurstTimer = null;
  #shakeUntil = -Infinity;
  #shakeStart = -Infinity;

  #raf = null;
  #lastFrameAt = 0;
  #resizeObserver = null;

  constructor({ superFirst = false } = {}) {
    this.#superFirstPending = Boolean(superFirst);
    this.#root = this.#buildDOM();
    this.#resize();
    this.#startLoop();
  }

  get superFirstPending() {
    return this.#superFirstPending;
  }

  get element() {
    return this.#root;
  }

  get spinning() {
    return this.#spinning;
  }

  get spinDuration() {
    return this.#spinDuration;
  }

  destroy() {
    if (this.#raf !== null) {
      cancelAnimationFrame(this.#raf);
      this.#raf = null;
    }
    clearTimeout(this.#secondBurstTimer);
    this.#resizeObserver?.disconnect();
  }

  #buildDOM() {
    const wrap = el('div', 'scene fortune-scene');

    this.#canvas = document.createElement('canvas');
    this.#canvas.className = 'fortune-canvas';
    this.#ctx = this.#canvas.getContext('2d');

    // Clean floating prize focal title right above the large wheel
    this.#resultBox = el('div', 'fortune-result');
    this.#resultTitle = el('div', 'fortune-result-title', 'Раскрутите колесо');
    this.#resultBox.append(this.#resultTitle);

    wrap.append(this.#canvas, this.#resultBox);

    this.#resizeObserver = new ResizeObserver(() => this.#resize());
    this.#resizeObserver.observe(wrap);

    return wrap;
  }

  #resize() {
    const rect = this.#root.getBoundingClientRect();
    this.#width = Math.max(320, Math.round(rect.width || window.innerWidth));
    this.#height = Math.max(320, Math.round(rect.height || window.innerHeight));
    this.#dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.#canvas.width = Math.round(this.#width * this.#dpr);
    this.#canvas.height = Math.round(this.#height * this.#dpr);
    this.#ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
  }

  // Triggered by horizontal wave gesture (dir: -1 for left / CCW, +1 for right / CW; speed: 0..1)
  spin(direction = 1, speed = 0.55) {
    const now = performance.now();
    if (this.#spinning || now < this.#lockedUntil) return false;

    const dir = direction < 0 ? -1 : 1;
    // Dampen wave-speed sensitivity ~2.5x so the wheel feels weighty and physical, not twitchy
    const strength = clamp(speed * 0.4, 0.08, 1.0);

    // First spin after launching via MF:1:FORTUNE:SUPER is guaranteed Суперприз; all subsequent spins use normal weights.
    let winningPrize;
    let winningIndex;
    if (this.#superFirstPending) {
      this.#superFirstPending = false;
      winningPrize = PRIZES.super;
      const superIndices = [];
      for (let i = 0; i < SECTOR_COUNT; i++) {
        if (SECTORS[i].id === 'super') superIndices.push(i);
      }
      winningIndex = superIndices[Math.floor(randomUniform() * superIndices.length)];
    } else {
      // Weighted drop roll: Конфеты 40%, Ручка 35%, Блокнот 15%, Записная книжка 10%, Суперприз 0%
      winningPrize = pickWeightedPrize();
      const candidates = [];
      for (let i = 0; i < SECTOR_COUNT; i++) {
        if (SECTORS[i].id === winningPrize.id) candidates.push(i);
      }

      // Strictly 50% near-miss (adjacent to Суперприз) / 50% away from Суперприз
      const nearSuperCandidates = candidates.filter(i => adjacentSuperSide(i) !== 0);
      const farFromSuperCandidates = candidates.filter(i => adjacentSuperSide(i) === 0);
      const useNearMiss = nearSuperCandidates.length > 0 && (farFromSuperCandidates.length === 0 || randomUniform() < 0.50);
      const pool = useNearMiss ? nearSuperCandidates : farFromSuperCandidates;
      winningIndex = pool[Math.floor(randomUniform() * pool.length)];
    }

    // Uniformly random landing spot anywhere inside the winning sector (keeping an 8% margin from the border pegs)
    const jitter = (randomUniform() - 0.5) * SECTOR_ANGLE * 0.84;

    const targetMod = (-winningIndex * SECTOR_ANGLE + jitter) % (Math.PI * 2);
    const currentMod = this.#angle % (Math.PI * 2);

    // Calmer, weighty 2..4 full rotations over a 2x longer duration (7.2s .. 10.6s)
    const fullTurns = Math.round(lerp(2, 4, strength));
    let delta = targetMod - currentMod;
    if (dir > 0) {
      while (delta <= 0) delta += Math.PI * 2;
      delta += fullTurns * Math.PI * 2;
    } else {
      while (delta >= 0) delta -= Math.PI * 2;
      delta -= fullTurns * Math.PI * 2;
    }

    clearTimeout(this.#secondBurstTimer);
    this.#spinning = true;
    this.#spinStartAt = now;
    this.#spinDuration = lerp(7200, 10600, strength);
    this.#spinStartAngle = this.#angle;
    this.#spinTargetAngle = this.#angle + delta;
    this.#pendingPrize = winningPrize;
    this.#winningSectorIndex = winningIndex;
    this.#winAt = -Infinity;

    this.#resultBox.dataset.state = 'spinning';
    this.#resultBox.classList.remove('win-pop');
    this.#resultTitle.textContent = '…';
    return true;
  }

  #spawnBurst(originX, originY, count, spreadMin, spreadMax, speedScale = 1) {
    const palette = ['#005aa1', '#0b84c8', '#38a3e8', '#7dd3fc', '#1d4ed8', '#ffffff'];
    const shapes = ['ribbon', 'ribbon', 'diamond', 'circle', 'star'];
    for (let i = 0; i < count; i++) {
      const ang = lerp(spreadMin, spreadMax, randomUniform());
      const spd = (240 + randomUniform() * 440) * speedScale;
      this.#particles.push({
        x: originX + (randomUniform() - 0.5) * 40,
        y: originY + (randomUniform() - 0.5) * 18,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 90 * speedScale,
        size: 4 + randomUniform() * 7,
        rot: randomUniform() * Math.PI * 2,
        vrot: (randomUniform() - 0.5) * 12,
        wobble: randomUniform() * Math.PI * 2,
        color: palette[Math.floor(randomUniform() * palette.length)],
        shape: shapes[Math.floor(randomUniform() * shapes.length)],
        drag: 0.982 + randomUniform() * 0.012,
        life: 1.0,
        decay: 0.28 + randomUniform() * 0.22,
      });
    }
  }

  #spawnCelebration() {
    const cx = this.#width * 0.5;
    const R = this.#wheelRadius();
    const pointerY = this.#wheelCenterY(R) - R - 10;

    // 1. Expanding luminous shockwave rings from the winning pointer
    this.#shockwaves.push(
      { x: cx, y: pointerY, r: 12, maxR: 320, life: 1.0, width: 3.2 },
      { x: cx, y: pointerY, r: 4, maxR: 460, life: 0.92, width: 1.8 }
    );

    // 2. Primary center fountain burst
    this.#spawnBurst(cx, pointerY, 72, -Math.PI * 0.92, -Math.PI * 0.08, 1.0);

    // 3. Secondary side-cannon dopamine burst 190ms later!
    clearTimeout(this.#secondBurstTimer);
    this.#secondBurstTimer = setTimeout(() => {
      this.#spawnBurst(cx - R * 0.36, pointerY + 60, 32, -Math.PI * 0.72, -Math.PI * 0.18, 0.92);
      this.#spawnBurst(cx + R * 0.36, pointerY + 60, 32, -Math.PI * 0.82, -Math.PI * 0.28, 0.92);
      this.#shockwaves.push({ x: cx, y: pointerY, r: 16, maxR: 380, life: 0.85, width: 2.0 });
    }, 190);

    // 3. Screen wobble / impact shake on win!
    this.#shakeStart = performance.now();
    this.#shakeUntil = this.#shakeStart + 620;

    this.#audio.win();
  }

  #wheelRadius() {
    // Leaves clean room for the thicker sculpted Las Vegas marquee bezel + 3D pointer
    return clamp(Math.min(this.#width * 0.45, this.#height * 0.63), 290, 650);
  }

  #wheelCenterY(R) {
    // Raises the wheel prominently up the screen (crown sits ~26–30% from top)
    return this.#height + R * 0.02;
  }

  #startLoop() {
    this.#lastFrameAt = performance.now();
    const tick = now => {
      this.#raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - this.#lastFrameAt) / 1000);
      this.#lastFrameAt = now;
      this.#update(now, dt);
      this.#render(now);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  #update(now, dt) {
    if (this.#spinning) {
      const t = clamp((now - this.#spinStartAt) / this.#spinDuration, 0, 1);
      // Casino-wheel friction curve: weighty start + long suspenseful crawl past final pegs
      const inv = 1 - t;
      const ease = 0.65 * (1 - Math.pow(inv, 3.4)) + 0.35 * (1 - Math.pow(inv, 2.1));
      this.#angle = lerp(this.#spinStartAngle, this.#spinTargetAngle, ease);

      const dirSign = this.#spinTargetAngle >= this.#spinStartAngle ? 1 : -1;
      // Smooth single-bulb marquee runner chasing in the spin direction, decelerating naturally with the wheel
      this.#bulbRunner = (this.#bulbRunner + dt * lerp(22, 6, t) * dirSign + 32) % 32;

      // Detect sector peg passing 12 o'clock for spring pointer deflection + crisp audio tick
      const norm = ((-this.#angle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      const sectorIdx = Math.floor((norm + SECTOR_ANGLE * 0.5) / SECTOR_ANGLE) % SECTOR_COUNT;
      if (sectorIdx !== this.#lastSectorIdx) {
        this.#lastSectorIdx = sectorIdx;
        const intensity = clamp(0.35 + (1 - t) * 0.65, 0.25, 1.0);
        this.#pointerKick = intensity * dirSign;
        this.#audio.tick(intensity);
      }

      if (t >= 1) {
        this.#angle = this.#spinTargetAngle;
        this.#spinning = false;
        this.#winAt = now;
        this.#lockedUntil = now + 2200;
        if (this.#pendingPrize) {
          this.#resultBox.dataset.state = 'won';
          this.#resultTitle.textContent = this.#pendingPrize.label;
          this.#resultBox.classList.remove('win-pop');
          void this.#resultBox.offsetWidth;
          this.#resultBox.classList.add('win-pop');
          this.#spawnCelebration();
        }
      }
    }

    // Spring-back decay on 12-o'clock pointer
    this.#pointerKick *= Math.exp(-14 * dt);
    if (Math.abs(this.#pointerKick) < 0.004) this.#pointerKick = 0;

    // Update damped screen-shake / wobble on win drop
    if (now < this.#shakeUntil) {
      const p = clamp((now - this.#shakeStart) / (this.#shakeUntil - this.#shakeStart), 0, 1);
      const decay = Math.pow(1 - p, 2.2);
      const sx = Math.sin(p * Math.PI * 9) * 7.5 * decay;
      const sy = Math.cos(p * Math.PI * 7) * 5.5 * decay;
      const rot = Math.sin(p * Math.PI * 6) * 0.42 * decay;
      this.#root.style.transform = `translate3d(${sx.toFixed(2)}px, ${sy.toFixed(2)}px, 0) rotate(${rot.toFixed(3)}deg)`;
    } else if (this.#root.style.transform) {
      this.#root.style.transform = '';
    }

    // Update shockwave rings
    for (let i = this.#shockwaves.length - 1; i >= 0; i--) {
      const sw = this.#shockwaves[i];
      sw.life -= dt * 1.15;
      sw.r = lerp(sw.maxR, 12, Math.max(0, sw.life * sw.life));
      if (sw.life <= 0) this.#shockwaves.splice(i, 1);
    }

    // Update celebration confetti & sparkles
    for (let i = this.#particles.length - 1; i >= 0; i--) {
      const p = this.#particles[i];
      p.vx *= p.drag;
      p.vy = p.vy * p.drag + 390 * dt;
      p.wobble += dt * 7;
      p.x += (p.vx + Math.sin(p.wobble) * 28) * dt;
      p.y += p.vy * dt;
      p.rot += p.vrot * dt;
      p.life -= dt * p.decay;
      if (p.life <= 0) this.#particles.splice(i, 1);
    }
  }

  #render(now) {
    const ctx = this.#ctx;
    const w = this.#width;
    const h = this.#height;
    ctx.clearRect(0, 0, w, h);

    // Clean Image-1 studio radial background
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.35, 60, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
    bgGrad.addColorStop(0, '#ffffff');
    bgGrad.addColorStop(0.65, '#f7fafd');
    bgGrad.addColorStop(1, '#eef3f9');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const R = this.#wheelRadius();
    const cx = w * 0.5;
    const cy = this.#wheelCenterY(R);
    const tSec = now / 1000;
    const winElapsed = !this.#spinning && this.#winAt > 0 ? (now - this.#winAt) / 1000 : -1;
    const winGlow = winElapsed >= 0 && winElapsed < 3.5
      ? (0.55 + 0.45 * Math.sin(winElapsed * 7)) * clamp(1 - winElapsed / 3.5, 0, 1)
      : 0;

    // Soft atmospheric halo behind the thick sculpted Las Vegas bezel (brightens on win!)
    const bezelOuter = R + 52;
    const bezelInner = R + 6;
    const halo = ctx.createRadialGradient(cx, cy, bezelOuter * 0.94, cx, cy, bezelOuter * 1.15);
    halo.addColorStop(0, `rgba(0, 90, 161, ${(0.14 + winGlow * 0.18).toFixed(3)})`);
    halo.addColorStop(0.55, `rgba(56, 163, 232, ${(0.05 + winGlow * 0.09).toFixed(3)})`);
    halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, bezelOuter * 1.15, Math.PI, Math.PI * 2);
    ctx.fill();

    // Thick 3D-molded Las Vegas marquee bezel casing (46px thick cylindrical metallic blue)
    const bezelGrad = ctx.createRadialGradient(cx, cy, bezelInner, cx, cy, bezelOuter);
    bezelGrad.addColorStop(0, '#002c54');
    bezelGrad.addColorStop(0.14, '#004785');
    bezelGrad.addColorStop(0.50, '#005da8');
    bezelGrad.addColorStop(0.86, '#00427a');
    bezelGrad.addColorStop(1, '#00284c');
    ctx.fillStyle = bezelGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, bezelOuter, 0, Math.PI * 2);
    ctx.fill();

    // Crisp outer rim highlight trim
    ctx.strokeStyle = winGlow > 0.05 ? `rgba(253, 230, 138, ${(0.45 + winGlow * 0.5).toFixed(3)})` : 'rgba(186, 230, 253, 0.55)';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Subtle inner metallic groove line
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, bezelInner + 1.5, 0, Math.PI * 2);
    ctx.stroke();

    // Clean inner white separator ring
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, bezelInner, 0, Math.PI * 2);
    ctx.fill();

    // Photorealistic Las Vegas marquee glass bulbs with soft blurred bloom
    const bulbCount = 32;
    const bulbTrackR = (bezelInner + bezelOuter) * 0.5;
    const inWinFlash = winElapsed >= 0 && winElapsed < 3.4;

    for (let i = 0; i < bulbCount; i++) {
      const ba = (i / bulbCount) * Math.PI * 2;
      const bx = cx + Math.cos(ba) * bulbTrackR;
      const by = cy + Math.sin(ba) * bulbTrackR;
      if (by > h + 40) continue;

      let brightness;
      if (inWinFlash) {
        // Win state: ALL bulbs flash simultaneously rapidly!
        brightness = Math.sin(winElapsed * 26) > 0 ? 1.0 : 0.10;
      } else if (this.#spinning) {
        // Spinning state: ONE single bright bulb chasing smoothly around the rim with a soft 2-bulb trail
        const spinDir = this.#spinTargetAngle >= this.#spinStartAngle ? 1 : -1;
        const trailDist = (((this.#bulbRunner - i) * spinDir) % bulbCount + bulbCount) % bulbCount;
        const aheadDist = bulbCount - trailDist;
        if (aheadDist < 0.8) {
          brightness = 0.10 + 0.90 * (1 - aheadDist / 0.8);
        } else if (trailDist < 2.8) {
          brightness = 0.10 + 0.90 * Math.pow(1 - trailDist / 2.8, 1.8);
        } else {
          brightness = 0.10;
        }
      } else {
        // Idle state: smooth, slow, gentle breathing wave
        const wave = 0.5 + 0.5 * Math.sin(tSec * 2.0 - i * 0.55);
        brightness = 0.16 + 0.84 * (wave * wave);
      }

      // 1. Recessed metallic socket bezel around each bulb
      ctx.fillStyle = 'rgba(0, 24, 48, 0.65)';
      ctx.beginPath();
      ctx.arc(bx, by, 10.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(148, 197, 238, 0.34)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // 2. Soft blurred atmospheric bloom (multi-stop radial falloff simulating optical lens glow)
      if (brightness > 0.18) {
        const bloomR = 18 + brightness * 24;
        const bloom = ctx.createRadialGradient(bx, by, 3, bx, by, bloomR);
        if (inWinFlash) {
          bloom.addColorStop(0, `rgba(255, 248, 214, ${(brightness * 0.72).toFixed(3)})`);
          bloom.addColorStop(0.32, `rgba(253, 224, 130, ${(brightness * 0.42).toFixed(3)})`);
          bloom.addColorStop(0.68, `rgba(245, 184, 46, ${(brightness * 0.14).toFixed(3)})`);
          bloom.addColorStop(1, 'rgba(245, 184, 46, 0)');
        } else {
          bloom.addColorStop(0, `rgba(255, 253, 242, ${(brightness * 0.68).toFixed(3)})`);
          bloom.addColorStop(0.30, `rgba(186, 230, 253, ${(brightness * 0.38).toFixed(3)})`);
          bloom.addColorStop(0.66, `rgba(56, 163, 232, ${(brightness * 0.14).toFixed(3)})`);
          bloom.addColorStop(1, 'rgba(56, 163, 232, 0)');
        }
        ctx.fillStyle = bloom;
        ctx.beginPath();
        ctx.arc(bx, by, bloomR, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3. 3D glass bulb dome with hot glowing filament core
      const bulbR = 8.4;
      const glassGrad = ctx.createRadialGradient(bx - 1.5, by - 1.5, 0.8, bx, by, bulbR);
      if (brightness > 0.25) {
        glassGrad.addColorStop(0, '#ffffff');
        glassGrad.addColorStop(0.42, inWinFlash
          ? `rgba(255, 247, 205, ${(0.65 + brightness * 0.35).toFixed(3)})`
          : `rgba(244, 250, 255, ${(0.60 + brightness * 0.40).toFixed(3)})`);
        glassGrad.addColorStop(0.82, inWinFlash
          ? `rgba(252, 211, 77, ${(0.55 + brightness * 0.40).toFixed(3)})`
          : `rgba(147, 197, 253, ${(0.45 + brightness * 0.45).toFixed(3)})`);
        glassGrad.addColorStop(1, inWinFlash ? 'rgba(217, 119, 6, 0.72)' : 'rgba(11, 132, 200, 0.65)');
      } else {
        // Dim/off translucent glass bulb
        glassGrad.addColorStop(0, 'rgba(203, 224, 242, 0.55)');
        glassGrad.addColorStop(0.6, 'rgba(104, 148, 186, 0.42)');
        glassGrad.addColorStop(1, 'rgba(14, 52, 92, 0.75)');
      }
      ctx.fillStyle = glassGrad;
      ctx.beginPath();
      ctx.arc(bx, by, bulbR, 0, Math.PI * 2);
      ctx.fill();

      // 4. Crisp curved glass specular reflection glint
      ctx.fillStyle = `rgba(255, 255, 255, ${(0.45 + brightness * 0.50).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(bx - 2.6, by - 2.8, 2.6, 1.5, -0.65, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw 12 sectors
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.#angle);

    for (let i = 0; i < SECTOR_COUNT; i++) {
      const sector = SECTORS[i];
      const startA = -Math.PI / 2 + i * SECTOR_ANGLE - SECTOR_ANGLE * 0.5;
      const endA = startA + SECTOR_ANGLE;
      const isWinner = !this.#spinning && i === this.#winningSectorIndex && winElapsed >= 0;

      if (sector.id === 'super') {
        const midA = -Math.PI / 2 + i * SECTOR_ANGLE;
        const gx = Math.cos(midA) * R;
        const gy = Math.sin(midA) * R;
        const gold = ctx.createLinearGradient(0, 0, gx, gy);
        gold.addColorStop(0.15, '#fde68a');
        gold.addColorStop(0.58, '#f6be34');
        gold.addColorStop(1, '#e59a16');
        ctx.fillStyle = gold;
      } else {
        ctx.fillStyle = sector.fill;
      }
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, R, startA, endA);
      ctx.closePath();
      ctx.fill();

      // Luminous dopamine shimmer pulse on the winning sector!
      if (isWinner && winGlow > 0.02) {
        ctx.fillStyle = sector.accent
          ? `rgba(125, 211, 252, ${(winGlow * 0.34).toFixed(3)})`
          : `rgba(11, 132, 200, ${(winGlow * 0.24).toFixed(3)})`;
        ctx.fill();
      }

      // Crisp radial hairline divider
      ctx.strokeStyle = isWinner && winGlow > 0.05 ? 'rgba(0, 90, 161, 0.55)' : 'rgba(0, 90, 161, 0.14)';
      ctx.lineWidth = isWinner && winGlow > 0.05 ? 2.2 : 1.2;
      ctx.stroke();

      // Sector label along radius with bold large Inter typography & generous outer padding
      ctx.save();
      ctx.rotate(-Math.PI / 2 + i * SECTOR_ANGLE);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = sector.ink;
      const fontSize = Math.round(clamp(R * 0.074, 28, 46));
      ctx.font = `700 ${fontSize}px Inter, Arial, sans-serif`;
      ctx.fillText(sector.short, R - 54, 0, R * 0.66);
      ctx.restore();
    }

    // Physical metallic divider pins (штырьки) at every sector corner that the pointer catches & flicks over
    for (let i = 0; i < SECTOR_COUNT; i++) {
      const pinA = -Math.PI / 2 + i * SECTOR_ANGLE - SECTOR_ANGLE * 0.5;
      const px = Math.cos(pinA) * (R - 10);
      const py = Math.sin(pinA) * (R - 10);

      // Subtle pin shadow
      ctx.fillStyle = 'rgba(15, 35, 62, 0.28)';
      ctx.beginPath();
      ctx.arc(px + 1.5, py + 2.2, 6.2, 0, Math.PI * 2);
      ctx.fill();

      // Brushed metallic chrome/steel pin dome
      const pinGrad = ctx.createRadialGradient(px - 2, py - 2, 0.6, px, py, 6.0);
      pinGrad.addColorStop(0, '#ffffff');
      pinGrad.addColorStop(0.45, '#e2e8f0');
      pinGrad.addColorStop(0.82, '#64748b');
      pinGrad.addColorStop(1, '#1e3a5f');
      ctx.fillStyle = pinGrad;
      ctx.beginPath();
      ctx.arc(px, py, 5.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(0, 72, 133, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // Tiny specular glint
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.arc(px - 1.8, py - 1.8, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Center hub cap
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.20, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 90, 161, 0.22)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();

    // Expanding shockwave rings from the 12-o'clock pointer on win
    for (const sw of this.#shockwaves) {
      ctx.save();
      ctx.strokeStyle = `rgba(11, 132, 200, ${(sw.life * 0.45).toFixed(3)})`;
      ctx.lineWidth = sw.width * sw.life;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Bigger sculpted 3D-faceted Las Vegas pointer reaching down over the metallic divider pins
    const pointerY = cy - bezelOuter - 4;
    const tipY = (bezelOuter + 4) - (R - 20); // extends cleanly past the pin track (R - 10)
    ctx.save();
    ctx.translate(cx, pointerY);
    ctx.rotate(this.#pointerKick * 0.36);

    // Subtle cast shadow onto the bezel & wheel beneath
    ctx.save();
    ctx.translate(0, 6);
    ctx.fillStyle = 'rgba(15, 35, 62, 0.28)';
    ctx.beginPath();
    ctx.arc(0, 0, 23, Math.PI, 0, false);
    ctx.quadraticCurveTo(23, 22, 0, tipY + 4);
    ctx.quadraticCurveTo(-23, 22, -23, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Outer crisp white framing lip
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, 0, 23.5, Math.PI, 0, false);
    ctx.quadraticCurveTo(23.5, 22, 0, tipY + 5);
    ctx.quadraticCurveTo(-23.5, 22, -23.5, 0);
    ctx.closePath();
    ctx.fill();

    // Left 3D lit facet (vibrant bright corporate blue)
    const leftFacet = ctx.createLinearGradient(-20, -18, 0, tipY);
    leftFacet.addColorStop(0, '#38a3e8');
    leftFacet.addColorStop(0.5, '#0b84c8');
    leftFacet.addColorStop(1, '#005aa1');
    ctx.fillStyle = leftFacet;
    ctx.beginPath();
    ctx.arc(0, 0, 20.5, Math.PI, -Math.PI * 0.5, false);
    ctx.lineTo(0, tipY);
    ctx.quadraticCurveTo(-20.5, 20, -20.5, 0);
    ctx.closePath();
    ctx.fill();

    // Right 3D shaded facet (deep navy corporate blue -> crisp central 3D ridge!)
    const rightFacet = ctx.createLinearGradient(0, -18, 20, tipY);
    rightFacet.addColorStop(0, '#0062b0');
    rightFacet.addColorStop(0.55, '#004885');
    rightFacet.addColorStop(1, '#00325e');
    ctx.fillStyle = rightFacet;
    ctx.beginPath();
    ctx.arc(0, 0, 20.5, -Math.PI * 0.5, 0, false);
    ctx.quadraticCurveTo(20.5, 20, 0, tipY);
    ctx.closePath();
    ctx.fill();

    // Subtle specular central ridge highlight
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, 14);
    ctx.lineTo(0, tipY - 4);
    ctx.stroke();

    // Metallic pivot hub cap (outer ring + inner rivet + specular glint)
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(0, 0, 11.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(0, 90, 161, 0.35)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    const rivetGrad = ctx.createRadialGradient(-2.6, -2.6, 0.6, 0, 0, 7.2);
    rivetGrad.addColorStop(0, '#7dd3fc');
    rivetGrad.addColorStop(0.55, '#005aa1');
    rivetGrad.addColorStop(1, '#00325e');
    ctx.fillStyle = rivetGrad;
    ctx.beginPath();
    ctx.arc(0, 0, 7.0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.beginPath();
    ctx.arc(-2.4, -2.4, 2.0, 0, Math.PI * 2);
    ctx.fill();

    // Extra luminous tip flash on win
    if (winGlow > 0.08) {
      ctx.fillStyle = `rgba(125, 211, 252, ${(winGlow * 0.65).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(0, tipY, 7 + winGlow * 5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // Celebratory spinning ribbons, diamonds, stars & sparkles
    for (const p of this.#particles) {
      ctx.save();
      ctx.globalAlpha = clamp(p.life, 0, 1);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      if (p.shape === 'ribbon') {
        const flip = Math.cos(p.wobble * 1.4);
        ctx.fillRect(-p.size, -p.size * 0.34 * flip, p.size * 2, p.size * 0.68 * Math.max(0.25, Math.abs(flip)));
      } else if (p.shape === 'diamond') {
        ctx.beginPath();
        ctx.moveTo(0, -p.size);
        ctx.lineTo(p.size * 0.65, 0);
        ctx.lineTo(0, p.size);
        ctx.lineTo(-p.size * 0.65, 0);
        ctx.closePath();
        ctx.fill();
      } else if (p.shape === 'star') {
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const rad = k % 2 === 0 ? p.size : p.size * 0.38;
          const a = (k * Math.PI) / 4;
          if (k === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
          else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
        }
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 0.55, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}
