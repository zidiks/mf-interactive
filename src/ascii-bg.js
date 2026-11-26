// Full-viewport 60fps pharmacy ASCII-mosaic background & pulse wave renderer
// Composition: central floating 3D ASCII capsule sampled from the real MF logo,
// surrounded by 5 floating 3D-shaded white scored tablets + smooth top camera pulse.

export const GRID_PITCH = 12;
const GLYPHS = ['.', ':', '+', 'o', 'x', 'Z', '%', 'X', '#'];

const BAYER_8 = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21],
];

const PULSE_PALETTES = {
  blue: {
    bg: [[212, 231, 246], [140, 186, 219], [36, 119, 183], [7, 89, 164]],
    ink: [[92, 140, 180], [29, 91, 144], [233, 244, 252], [245, 250, 255]],
  },
  emerald: {
    bg: [[208, 240, 226], [124, 200, 172], [31, 148, 112], [18, 110, 82]],
    ink: [[72, 138, 115], [21, 89, 67], [235, 250, 244], [244, 253, 249]],
  },
  terracotta: {
    bg: [[248, 224, 210], [235, 166, 134], [217, 104, 58], [176, 72, 34]],
    ink: [[181, 110, 82], [122, 53, 25], [255, 244, 238], [255, 248, 244]],
  },
};

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function hash2(c, r) {
  const n = Math.sin(c * 127.1 + r * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function drawRGBCell(ctx, col, row, br, bg, bb, ba, ir, ig, ib, ia, glyph) {
  if (ba <= 0.02 && ia <= 0.02) return;
  const x = col * GRID_PITCH;
  const y = row * GRID_PITCH;
  ctx.fillStyle = `rgba(${br | 0},${bg | 0},${bb | 0},${ba.toFixed(3)})`;
  ctx.fillRect(x + 1, y + 1, GRID_PITCH - 2, GRID_PITCH - 2);
  ctx.fillStyle = `rgba(${ir | 0},${ig | 0},${ib | 0},${ia.toFixed(3)})`;
  ctx.fillText(glyph, x + GRID_PITCH * 0.5, y + GRID_PITCH * 0.5 + 0.5);
}

function drawPaletteCell(ctx, col, row, intensity, coverage, paletteKey) {
  if (coverage <= 0.03) return;
  const pal = PULSE_PALETTES[paletteKey] || PULSE_PALETTES.blue;
  const level = Math.min(3, Math.max(0, Math.floor(clamp(intensity, 0, 0.999) * 4)));
  const [br, bg, bb] = pal.bg[level];
  const [ir, ig, ib] = pal.ink[level];
  const jitter = (hash2(col, row) - 0.5) * 0.85;
  const glyphIdx = clamp(Math.floor(intensity * (GLYPHS.length - 1) + jitter), 0, GLYPHS.length - 1);
  drawRGBCell(
    ctx,
    col,
    row,
    br,
    bg,
    bb,
    coverage * (0.48 + level * 0.14),
    ir,
    ig,
    ib,
    coverage * (0.64 + level * 0.1),
    GLYPHS[glyphIdx]
  );
}

// 5 orbiting 3D scored white tablets positioned to mirror the user's hero composition
const TABLET_SPECS = [
  { rx: 0.43, ry: 0.21, size: 0.056, grooveAngle: 0.68, phase: 0.4, speed: 0.72, ampY: 1.05, depth: 1.0 },
  { rx: 0.17, ry: 0.37, size: 0.034, grooveAngle: 0.32, phase: 1.9, speed: 0.60, ampY: 0.80, depth: 0.78 },
  { rx: 0.75, ry: 0.26, size: 0.034, grooveAngle: 0.42, phase: 3.1, speed: 0.66, ampY: 0.85, depth: 0.78 },
  { rx: 0.29, ry: 0.73, size: 0.052, grooveAngle: 0.86, phase: 4.5, speed: 0.76, ampY: 1.00, depth: 0.96 },
  { rx: 0.76, ry: 0.72, size: 0.047, grooveAngle: 0.56, phase: 5.4, speed: 0.68, ampY: 0.92, depth: 0.90 },
];

export class AsciiBackground {
  #canvas;
  #ctx;
  #width = 1440;
  #height = 900;
  #cols = 120;
  #rows = 75;
  #ripples = [];
  #cursor = null;
  #raf = null;
  #lastFrame = 0;
  #dimmed = false;
  #reducedMotion = false;
  #cameraOrigin = { x: 720, y: -24 };

  constructor(canvas) {
    this.#canvas = canvas;
    this.#ctx = canvas.getContext('2d');
    this.#reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.resize(window.innerWidth, window.innerHeight);
  }

  resize(width, height) {
    this.#width = Math.max(320, Math.round(width));
    this.#height = Math.max(240, Math.round(height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.#canvas.width = Math.round(this.#width * dpr);
    this.#canvas.height = Math.round(this.#height * dpr);
    this.#ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.#cols = Math.ceil(this.#width / GRID_PITCH);
    this.#rows = Math.ceil(this.#height / GRID_PITCH);
  }

  setDimmed(dimmed) {
    this.#dimmed = Boolean(dimmed);
  }

  setCameraOrigin(x, y) {
    this.#cameraOrigin = { x, y };
  }

  setCursor(point) {
    this.#cursor = point;
  }

  addRipple(x, y, palette = 'blue') {
    this.#ripples.push({ x, y, born: performance.now(), palette, maxR: 180 });
    if (this.#ripples.length > 6) this.#ripples.shift();
  }

  start() {
    if (this.#raf !== null) return;
    const tick = now => {
      this.#raf = requestAnimationFrame(tick);
      if (this.#reducedMotion && now - this.#lastFrame < 140) return;
      this.#lastFrame = now;
      this.#ripples = this.#ripples.filter(r => now - r.born < 950);
      this.#draw(now);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  stop() {
    if (this.#raf !== null) {
      cancelAnimationFrame(this.#raf);
      this.#raf = null;
    }
  }

  #draw(now) {
    const ctx = this.#ctx;
    const w = this.#width;
    const h = this.#height;
    const t = this.#reducedMotion ? 0 : now / 1000;

    ctx.clearRect(0, 0, w, h);

    // 1. Subtle soft cool-sky ambient glow on left fading to crisp white (echoing the composition's airy light)
    const sky = ctx.createLinearGradient(0, 0, w, h * 0.25);
    sky.addColorStop(0, 'rgba(136, 206, 248, 0.22)');
    sky.addColorStop(0.55, 'rgba(218, 240, 253, 0.10)');
    sky.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // 2. Subtle full-viewport graph-paper grid
    ctx.strokeStyle = 'rgba(12, 76, 123, 0.026)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x += GRID_PITCH) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
    }
    for (let y = 0; y <= h; y += GRID_PITCH) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
    }
    ctx.stroke();

    ctx.font = '600 9.5px "IBM Plex Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // 3. Smooth breathing ASCII pulse wave from top camera origin
    if (!this.#dimmed) {
      this.#drawCameraPulse(ctx, t);
    }

    // 4. Hero composition: 5 floating 3D scored white tablets + giant central 3D MF capsule
    ctx.save();
    if (this.#dimmed) ctx.globalAlpha = 0.18;

    const minDim = Math.min(this.#cols, this.#rows);
    for (const spec of TABLET_SPECS) {
      const cx = this.#cols * spec.rx + Math.cos(t * spec.speed * 0.7 + spec.phase) * 0.55;
      const cy = this.#rows * spec.ry + Math.sin(t * spec.speed + spec.phase) * spec.ampY;
      const rad = Math.max(2.6, minDim * spec.size);
      const angle = spec.grooveAngle + Math.sin(t * 0.45 + spec.phase) * 0.09;
      this.#drawWhiteTablet(ctx, cx, cy, rad, angle, spec.depth, t);
    }

    // Giant tilted central MF capsule
    const capCx = this.#cols * 0.50;
    const capCy = this.#rows * 0.51 + Math.sin(t * 0.85) * 0.85;
    const capAngle = 0.135 + Math.sin(t * 0.42) * 0.025; // gentle ~8 deg tilt like the ref!
    const capRadius = clamp(minDim * 0.115, 5.6, 10.5);
    const capHalfLen = capRadius * 2.45;
    this.#drawHeroCapsule(ctx, capCx, capCy, capHalfLen, capRadius, capAngle, t);

    ctx.restore();

    // 5. Soft drifting ambient ASCII micro-particles
    ctx.fillStyle = 'rgba(12, 76, 123, 0.16)';
    for (let i = 0; i < 28; i++) {
      const col = Math.floor((hash2(i, 1) * this.#cols + t * (0.24 + (i % 3) * 0.1)) % this.#cols);
      const row = Math.floor((hash2(i, 2) * this.#rows + Math.sin(t * 0.4 + i) * 1.2 + this.#rows) % this.#rows);
      ctx.fillText(i % 4 === 0 ? '+' : '.', col * GRID_PITCH + GRID_PITCH * 0.5, row * GRID_PITCH + GRID_PITCH * 0.5);
    }

    // 6. Interactive cursor & gesture ripples
    this.#drawRipples(ctx, now, t);
  }

  #drawWhiteTablet(ctx, cx, cy, rad, grooveAngle, depth, t) {
    // 3D cylinder side thickness offset downward
    const thickY = Math.max(0.85, rad * 0.24);
    const bound = Math.ceil(rad + thickY) + 2;
    const c0 = Math.max(0, Math.floor(cx - bound));
    const c1 = Math.min(this.#cols - 1, Math.ceil(cx + bound));
    const r0 = Math.max(0, Math.floor(cy - bound));
    const r1 = Math.min(this.#rows - 1, Math.ceil(cy + bound));
    const cos = Math.cos(-grooveAngle);
    const sin = Math.sin(-grooveAngle);

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const dxTop = c - cx;
        const dyTop = r - cy;
        const dTop = Math.hypot(dxTop, dyTop);
        const topCov = 1 - smoothstep(rad - 0.8, rad + 0.7, dTop);

        // Lower 3D bevel/side
        const dySide = r - (cy + thickY);
        const dSide = Math.hypot(dxTop, dySide);
        const sideCov = 1 - smoothstep(rad - 0.75, rad + 0.75, dSide);

        if (topCov <= 0.03 && sideCov <= 0.03) continue;

        const jitter = (hash2(c, r) - 0.5) * 0.6;

        if (topCov > 0.18) {
          // Top pearl-white tablet face with diagonal score groove (риска)
          const lx = dxTop * cos - dyTop * sin;
          const ly = dxTop * sin + dyTop * cos;
          const grooveWidth = Math.max(0.42, rad * 0.12);
          const inGroove = Math.abs(ly) < grooveWidth && Math.abs(lx) < rad * 0.84;
          const grooveStrength = inGroove ? smoothstep(grooveWidth, 0, Math.abs(ly)) : 0;

          // Soft directional 3D light from upper-left
          const shade = clamp(0.5 + (-dxTop * 0.08 - dyTop * 0.1) / rad, 0.15, 0.95);
          const rim = smoothstep(rad * 0.66, rad * 0.96, dTop);

          // Blend white pearl face with subtle cool-warm stone shading & darker groove
          let br = 247 - (1 - shade) * 24 - rim * 16 - grooveStrength * 52;
          let bg = 248 - (1 - shade) * 22 - rim * 14 - grooveStrength * 50;
          let bb = 249 - (1 - shade) * 18 - rim * 10 - grooveStrength * 44;

          let ir = 152 - grooveStrength * 64 - rim * 24;
          let ig = 166 - grooveStrength * 60 - rim * 20;
          let ib = 182 - grooveStrength * 52 - rim * 16;

          const glyph = grooveStrength > 0.35
            ? 'X'
            : rim > 0.55
              ? '+'
              : shade > 0.62
                ? '.'
                : ':';

          drawRGBCell(
            ctx,
            c,
            r,
            br,
            bg,
            bb,
            topCov * (0.86 * depth + 0.1),
            ir,
            ig,
            ib,
            topCov * (0.58 + grooveStrength * 0.34),
            glyph
          );
        } else {
          // 3D cylindrical bottom thickness edge (cool shadow stone)
          const shimmer = 0.94 + 0.06 * Math.sin(t + c * 0.3);
          const idx = clamp(Math.floor(3 + jitter), 1, 5);
          drawRGBCell(
            ctx,
            c,
            r,
            196 * shimmer,
            204 * shimmer,
            212 * shimmer,
            sideCov * 0.82 * depth,
            110,
            124,
            138,
            sideCov * 0.66 * depth,
            GLYPHS[idx]
          );
        }
      }
    }
  }

  #drawHeroCapsule(ctx, cx, cy, halfLen, radius, angle, t) {
    const thickY = Math.max(1.5, radius * 0.28);
    const boundX = Math.ceil(halfLen + radius) + 4;
    const boundY = Math.ceil(halfLen * Math.abs(Math.sin(angle)) + radius + thickY) + 4;
    const c0 = Math.max(0, Math.floor(cx - boundX));
    const c1 = Math.min(this.#cols - 1, Math.ceil(cx + boundX));
    const r0 = Math.max(0, Math.floor(cy - boundY));
    const r1 = Math.min(this.#rows - 1, Math.ceil(cy + boundY));
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const totalW = (halfLen + radius) * 2;
    const totalH = radius * 2;

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        // Top face local coords
        const dxTop = c - cx;
        const dyTop = r - cy;
        const lx = dxTop * cos - dyTop * sin;
        const ly = dxTop * sin + dyTop * cos;
        const dTop = distToSegment(lx, ly, -halfLen, 0, halfLen, 0);
        const topCov = 1 - smoothstep(radius - 0.8, radius + 0.7, dTop);

        // 3D extruded underside local coords
        const dySide = r - (cy + thickY);
        const sx = dxTop * cos - dySide * sin;
        const sy = dxTop * sin + dySide * cos;
        const dSide = distToSegment(sx, sy, -halfLen, 0, halfLen, 0);
        const sideCov = 1 - smoothstep(radius - 0.75, radius + 0.75, dSide);

        if (topCov <= 0.03 && sideCov <= 0.03) continue;

        const isLeftHalf = lx < -0.15;
        const jitter = (hash2(c, r) - 0.5) * 0.9;

        if (topCov > 0.16) {
          // Clean flat two-tone 3D capsule with subtle ambient wave shimmer
          const sheen = 0.06 * Math.sin(t * 1.2 - lx * 0.14 + ly * 0.1);
          const rim = smoothstep(radius * 0.75, radius * 0.98, dTop);

          // Left half: vibrant cyan (#16b8ea), Right half: corporate Minfarm blue (#0b84c8)
          let br = isLeftHalf ? 24 : 14;
          let bg = isLeftHalf ? 184 : 132;
          let bb = isLeftHalf ? 232 : 198;

          br = clamp(br + sheen * 42 - rim * 12, 0, 255);
          bg = clamp(bg + sheen * 38 - rim * 14, 0, 255);
          bb = clamp(bb + sheen * 28 - rim * 10, 0, 255);

          const glyph = Math.abs(lx) < 0.55
            ? ':'
            : GLYPHS[clamp(Math.floor((isLeftHalf ? 5.0 : 6.3) + sheen * 7 + jitter), 2, 7)];

          drawRGBCell(
            ctx,
            c,
            r,
            br,
            bg,
            bb,
            topCov * 0.91,
            236,
            248,
            255,
            topCov * 0.70,
            glyph
          );
        } else {
          // 3D extruded capsule thickness in deeper cyan/blue
          const sideLeft = sx < -0.15;
          const br = sideLeft ? 16 : 6;
          const bg = sideLeft ? 148 : 96;
          const bb = sideLeft ? 196 : 158;
          const glyph = GLYPHS[clamp(Math.floor(6.5 + jitter), 4, 8)];
          drawRGBCell(ctx, c, r, br, bg, bb, sideCov * 0.92, 184, 224, 248, sideCov * 0.65, glyph);
        }
      }
    }
  }

  #drawCameraPulse(ctx, t) {
    const cx = this.#cameraOrigin.x;
    const cy = this.#cameraOrigin.y;
    const maxR = Math.min(this.#width, this.#height) * 0.48;
    const speed = 44;
    const rings = [
      { r: ((t * speed) % maxR), band: 34, pal: 'blue', boost: 0.92 },
      { r: (((t * speed) + maxR * 0.5) % maxR), band: 30, pal: 'emerald', boost: 0.62 },
    ];

    const minC = Math.max(0, Math.floor((cx - maxR - 36) / GRID_PITCH));
    const maxC = Math.min(this.#cols - 1, Math.ceil((cx + maxR + 36) / GRID_PITCH));
    const minR = Math.max(0, Math.floor((cy - maxR - 36) / GRID_PITCH));
    const maxRRow = Math.min(this.#rows - 1, Math.ceil((cy + maxR + 36) / GRID_PITCH));

    for (let r = minR; r <= maxRRow; r++) {
      for (let c = minC; c <= maxC; c++) {
        const px = c * GRID_PITCH + GRID_PITCH * 0.5;
        const py = r * GRID_PITCH + GRID_PITCH * 0.5;
        const d = Math.hypot(px - cx, py - cy);
        if (d > maxR + 28) continue;

        for (const ring of rings) {
          const edge = Math.abs(d - ring.r);
          if (edge > ring.band) continue;
          const radialFade = smoothstep(maxR + 24, 24, d);
          const bandFade = smoothstep(ring.band, 0, edge);
          const strength = radialFade * bandFade * ring.boost;
          if (strength < 0.08) continue;
          const bayer = (BAYER_8[r & 7][c & 7] + 0.5) / 64;
          const dithered = smoothstep(bayer * 0.72, bayer * 0.72 + 0.36, strength);
          if (dithered <= 0.04) continue;
          drawPaletteCell(ctx, c, r, clamp(strength * 1.1, 0.1, 0.95), dithered * 0.84, ring.pal);
          break;
        }
      }
    }
  }

  #drawRipples(ctx, now, t) {
    const active = [...this.#ripples];
    if (this.#cursor) {
      active.push({
        x: this.#cursor.x,
        y: this.#cursor.y,
        born: now - 160,
        palette: 'blue',
        maxR: 56,
        soft: true,
      });
    }

    for (const rp of active) {
      const progress = Math.min(1, (now - rp.born) / 950);
      const radius = rp.soft ? 28 + Math.sin(t * 3.5) * 4 : progress * rp.maxR;
      const fade = rp.soft ? 0.36 : 1 - progress;
      const minC = Math.max(0, Math.floor((rp.x - radius - 18) / GRID_PITCH));
      const maxC = Math.min(this.#cols - 1, Math.ceil((rp.x + radius + 18) / GRID_PITCH));
      const minR = Math.max(0, Math.floor((rp.y - radius - 18) / GRID_PITCH));
      const maxR = Math.min(this.#rows - 1, Math.ceil((rp.y + radius + 18) / GRID_PITCH));
      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const px = c * GRID_PITCH + GRID_PITCH * 0.5;
          const py = r * GRID_PITCH + GRID_PITCH * 0.5;
          const edge = Math.abs(Math.hypot(px - rp.x, py - rp.y) - radius);
          if (edge > 16) continue;
          const strength = smoothstep(16, 0, edge) * fade;
          if (strength < 0.08) continue;
          drawPaletteCell(ctx, c, r, strength * 0.88, strength * 0.75, rp.palette);
        }
      }
    }
  }
}

// ASCII-mosaic transition pulse wave radiating from camera origin across full viewport
export function drawAsciiWave(ctx, centerX, centerY, radius, width, height) {
  const pitch = GRID_PITCH;
  const outer = radius + 112;
  const inner = Math.max(0, radius - 46);
  const tracks = [
    { ring: radius, band: 16, density: 0.96, bg: 'rgba(7, 89, 164, 0.92)', ink: '#f2f9ff', glyph: '#' },
    { ring: radius - 22, band: 18, density: 0.72, bg: 'rgba(36, 119, 183, 0.82)', ink: '#e5f3fc', glyph: 'X' },
    { ring: radius + 34, band: 20, density: 0.56, bg: 'rgba(140, 186, 219, 0.72)', ink: '#0c4c7b', glyph: '+' },
    { ring: radius + 76, band: 26, density: 0.42, bg: 'rgba(27, 138, 107, 0.52)', ink: '#125943', glyph: ':' },
  ];

  ctx.clearRect(0, 0, width, height);
  ctx.font = '600 9.5px "IBM Plex Mono", Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const startRow = Math.max(0, Math.floor((centerY - outer) / pitch));
  const endRow = Math.min(Math.floor(height / pitch), Math.ceil((centerY + outer) / pitch));

  for (let row = startRow; row <= endRow; row++) {
    const dy = (row + 0.5) * pitch - centerY;
    if (Math.abs(dy) >= outer) continue;
    const extent = Math.sqrt(outer * outer - dy * dy);
    const gap = Math.abs(dy) < inner ? Math.sqrt(inner * inner - dy * dy) : 0;
    const endCol = Math.min(Math.floor(width / pitch), Math.ceil((centerX + extent) / pitch));
    const startCol = Math.max(0, Math.floor((centerX - extent) / pitch));

    for (let col = startCol; col <= endCol; col++) {
      const dx = (col + 0.5) * pitch - centerX;
      if (Math.abs(dx) < gap) continue;
      const d = Math.hypot(dx, dy);

      for (const track of tracks) {
        const edge = Math.abs(d - track.ring);
        if (edge >= track.band) continue;
        const threshold = (BAYER_8[row & 7][col & 7] + 0.5) / 64;
        if ((1 - edge / track.band) * track.density <= threshold) continue;

        const x = col * pitch;
        const y = row * pitch;
        ctx.fillStyle = track.bg;
        ctx.fillRect(x + 1, y + 1, pitch - 2, pitch - 2);
        ctx.fillStyle = track.ink;
        ctx.fillText(track.glyph, x + pitch * 0.5, y + pitch * 0.5 + 0.5);
        break;
      }
    }
  }
}
