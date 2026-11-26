import { PHARMACY_DATA } from './data/pharmacies.js';

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (current, target, lambda, dt) => lerp(current, target, 1 - Math.exp(-lambda * dt));

// Lazy-loaded image cache for real pharmacy photos from https://api.minfarm.by/department-v2/
const PHOTO_CACHE = new Map();
function getPharmacyPhoto(url) {
  if (!url) return null;
  let entry = PHOTO_CACHE.get(url);
  if (!entry) {
    const img = new Image();
    img.decoding = 'async';
    entry = { img, loaded: false, failed: false };
    img.onload = () => { entry.loaded = true; };
    img.onerror = () => { entry.failed = true; };
    img.src = url;
    PHOTO_CACHE.set(url, entry);
  }
  return entry.loaded && !entry.failed ? entry.img : null;
}

const COS_LAT = Math.cos((53.75 * Math.PI) / 180);
const CENTER_LAT = (PHARMACY_DATA.bounds.minLat + PHARMACY_DATA.bounds.maxLat) * 0.5;
const CENTER_LON = (PHARMACY_DATA.bounds.minLon + PHARMACY_DATA.bounds.maxLon) * 0.5;
const SPAN_LAT = PHARMACY_DATA.bounds.maxLat - PHARMACY_DATA.bounds.minLat;
const SPAN_LON = (PHARMACY_DATA.bounds.maxLon - PHARMACY_DATA.bounds.minLon) * COS_LAT;

// Map real Minsk Oblast geo coords onto a generous spherical cap on the 3D globe
function geoToSphere(lat, lon) {
  const nx = ((lon - CENTER_LON) * COS_LAT) / (SPAN_LON * 0.5); // -1..1
  const ny = (lat - CENTER_LAT) / (SPAN_LAT * 0.5);             // -1..1
  return {
    sLon: nx * 0.44, // radians on globe
    sLat: ny * 0.30, // radians on globe
  };
}

function formatSettlement(str) {
  return (str || '')
    .replace(/\b(г\.п\.|г\.|аг\.|д\.|п\.|к\.п\.)(?=\S)/gi, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pluralAptek(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} аптека`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} аптеки`;
  return `${n} аптек`;
}

// Order districts starting with Минский район, then clockwise around Minsk
const ORDERED_DISTRICTS = (() => {
  const minsk = PHARMACY_DATA.districts.find(d => d.id === 'Минский район') || PHARMACY_DATA.districts[0];
  const rest = PHARMACY_DATA.districts
    .filter(d => d.id !== minsk.id)
    .sort((a, b) => {
      const angA = Math.atan2(a.lat - minsk.lat, (a.lon - minsk.lon) * COS_LAT);
      const angB = Math.atan2(b.lat - minsk.lat, (b.lon - minsk.lon) * COS_LAT);
      return angB - angA;
    });

  return [minsk, ...rest].map((d, index) => {
    const sph = geoToSphere(d.lat, d.lon);
    const items = PHARMACY_DATA.pharmacies.filter(p => p.district === d.id);
    const roundTheClockCount = items.filter(p => p.roundTheClock).length;
    const seenCities = new Set();
    const cleanCities = [];
    for (const rawCity of d.cities) {
      const formatted = formatSettlement(rawCity);
      const key = formatted.toLowerCase();
      if (formatted && !seenCities.has(key)) {
        seenCities.add(key);
        cleanCities.push(formatted);
      }
    }
    return {
      ...d,
      index,
      ...sph,
      items,
      roundTheClockCount,
      cleanCities,
    };
  });
})();

const DISTRICT_COUNT = ORDERED_DISTRICTS.length;

const SPHERE_PHARMACIES = PHARMACY_DATA.pharmacies.map(p => ({
  ...p,
  ...geoToSphere(p.lat, p.lon),
}));

const UNIQUE_CITIES_COUNT = new Set(
  PHARMACY_DATA.pharmacies
    .map(p => (p.city || '').replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean)
).size;

// Precompute dense circular dotted matrix of Minsk Oblast on the 3D sphere, tagging each dot with its nearest district
const GLOBE_DOTS = (() => {
  const dots = [];
  const stepLon = 0.0135;
  const stepLat = 0.0125;

  // Ambient globe latitude/longitude dots outside Minsk Oblast for unmistakable 3D sphere rotation
  for (let lat = -0.84; lat <= 0.84; lat += 0.038) {
    const cosL = Math.max(0.25, Math.cos(lat));
    const lonStep = 0.040 / cosL;
    for (let lon = -1.35; lon <= 1.35; lon += lonStep) {
      dots.push({
        sLon: lon,
        sLat: lat,
        districtId: null,
        ambient: true,
        density: 0.4,
      });
    }
  }

  // Dense Minsk Oblast circular dot silhouette derived from real pharmacy coordinates
  for (let lat = -0.38; lat <= 0.38; lat += stepLat) {
    for (let lon = -0.54; lon <= 0.54; lon += stepLon) {
      let minDist = Infinity;
      let influence = 0;
      let nearestDistrict = null;

      for (const p of SPHERE_PHARMACIES) {
        const d = Math.hypot(lon - p.sLon, lat - p.sLat);
        if (d < minDist) {
          minDist = d;
          nearestDistrict = p.district;
        }
        if (d < 0.095) influence += 1 - d / 0.095;
      }

      if (minDist < 0.068 || influence > 0.48) {
        dots.push({
          sLon: lon,
          sLat: lat,
          districtId: nearestDistrict,
          ambient: false,
          density: clamp(0.45 + influence * 0.16, 0.45, 1),
        });
      }
    }
  }

  return dots;
})();

const BASE_TILT = 0.42; // tilts sphere so the active district sits on the front-upper fisheye dome
const ARC_STEP_ANGLE = 0.155; // radians between adjacent districts on the arc ticker

function wrapIndex(val) {
  return ((val % DISTRICT_COUNT) + DISTRICT_COUNT) % DISTRICT_COUNT;
}

function shortestDelta(from, to) {
  let d = ((to - from) % DISTRICT_COUNT + DISTRICT_COUNT) % DISTRICT_COUNT;
  if (d > DISTRICT_COUNT / 2) d -= DISTRICT_COUNT;
  return d;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export class PharmacyMapView {
  #root;
  #canvas;
  #ctx;
  #callout;
  #calloutBody;
  #width = 1440;
  #height = 900;
  #dpr = 1;

  // Continuous dial position in district units (0 .. DISTRICT_COUNT)
  #dialPos = 0;
  #dialTarget = 0;
  #dialVel = 0;
  #activeIndex = 0;
  #selectedPharmacyId = null;

  // 3D globe rotation angles (radians) & locked close-up fisheye zoom (no zoom-out bounce on switch)
  #rotLon = ORDERED_DISTRICTS[0].sLon;
  #rotLat = ORDERED_DISTRICTS[0].sLat;
  #globeZoom = 4.2;
  #fisheyeMix = 1.0;

  // District reveal animation (smooth crossfade out of previous -> line drop -> silky radial ignition)
  #prevDistrictId = null;
  #prevFade = 0;
  #revealPhase = 0;       // continuous seconds elapsed since reveal triggered
  #revealTriggered = true;
  #revealLineProgress = 0;
  #revealWaveRadius = 0;
  #calloutX = null;
  #calloutY = null;

  // Drag / pointer / hand scrub state
  #dragging = false;
  #dragStartX = 0;
  #dragStartDial = 0;
  #lastDragX = 0;
  #handPrevNormX = null;
  #handScrubActive = false;
  #lastInteractionAt = 0;

  // Hit targets updated every frame for clicks
  #arcHitTargets = [];
  #pinHitTargets = [];
  #activePinScreen = null;

  #raf = null;
  #lastFrameAt = 0;
  #lastCalloutKey = '';
  #onRipple;
  #onExit;
  #resizeObserver = null;

  constructor({ onRipple, onExit } = {}) {
    this.#onRipple = onRipple || (() => {});
    this.#onExit = onExit || (() => {});
    this.#root = this.#buildDOM();
    this.#resize();
    this.#renderCallout();
    this.#startLoop();
  }

  get element() {
    return this.#root;
  }

  // Kept for compatibility with main.js back/zoom checks
  get zoomed() {
    return false;
  }

  get activeDistrict() {
    return ORDERED_DISTRICTS[this.#activeIndex];
  }

  destroy() {
    if (this.#raf !== null) {
      cancelAnimationFrame(this.#raf);
      this.#raf = null;
    }
    this.#resizeObserver?.disconnect();
  }

  #buildDOM() {
    const wrap = el('div', 'scene map-scene');

    // Full-bleed interactive 3D globe + arc ticker canvas
    this.#canvas = document.createElement('canvas');
    this.#canvas.className = 'globe-canvas';
    this.#ctx = this.#canvas.getContext('2d');

    // Top editorial header + KPI strip (Image 1 style, zero buttons — pure gesture & QR kiosk)
    const header = el('header', 'presence-header');

    const titleWrap = el('div', 'presence-title-wrap');
    titleWrap.append(
      el('h1', 'presence-title', 'Аптечная сеть Минской области')
    );

    const kpiStrip = el('div', 'presence-kpis');
    const kpis = [
      { value: String(PHARMACY_DATA.stats.total), label: 'Всего аптек' },
      { value: String(PHARMACY_DATA.stats.districts), label: 'Районов области' },
      { value: String(PHARMACY_DATA.stats.production), label: 'Производственных' },
      { value: String(PHARMACY_DATA.stats.centers), label: 'ЦРА / ЦМА / ЦГА' },
      { value: `${UNIQUE_CITIES_COUNT}+`, label: 'Населённых пунктов' },
    ];
    for (const item of kpis) {
      const box = el('div', 'presence-kpi');
      box.append(
        el('strong', 'presence-kpi-val', item.value),
        el('span', 'presence-kpi-dash'),
        el('span', 'presence-kpi-label', item.label)
      );
      kpiStrip.append(box);
    }

    header.append(titleWrap, kpiStrip);

    // Floating editorial district callout (Image 1 "US and Canada" style, positioned next to leader line)
    this.#callout = el('aside', 'district-callout');
    this.#calloutBody = el('div', 'district-callout-body');
    this.#callout.append(this.#calloutBody);

    wrap.append(this.#canvas, header, this.#callout);

    // Wheel scrolling on the entire map scene spins the arc ticker & globe
    wrap.addEventListener('wheel', e => {
      e.preventDefault();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.#nudgeDial(delta * 0.0042);
    }, { passive: false });

    // Pointer drag & click on canvas
    this.#canvas.addEventListener('pointerdown', e => {
      this.#dragging = true;
      this.#dragStartX = e.clientX;
      this.#lastDragX = e.clientX;
      this.#dragStartDial = this.#dialPos;
      this.#dialVel = 0;
      this.#canvas.setPointerCapture(e.pointerId);
    });

    this.#canvas.addEventListener('pointermove', e => {
      if (!this.#dragging) return;
      const dx = e.clientX - this.#lastDragX;
      this.#lastDragX = e.clientX;
      const delta = -dx / 155;
      this.#dialPos += delta;
      this.#dialTarget = Math.round(this.#dialPos);
      this.#dialVel = delta * 18;
      this.#lastInteractionAt = performance.now();
      this.#syncActiveFromDial();
    });

    this.#canvas.addEventListener('pointerup', e => {
      if (!this.#dragging) return;
      this.#dragging = false;
      const moved = Math.abs(e.clientX - this.#dragStartX);
      if (moved < 8) {
        this.#handleCanvasClick(e.clientX, e.clientY);
      } else {
        // Snap with subtle inertia
        this.#dialTarget = Math.round(this.#dialPos + clamp(this.#dialVel * 0.14, -2.5, 2.5));
        this.#syncActiveFromDial(true);
      }
    });

    this.#canvas.addEventListener('pointercancel', () => {
      this.#dragging = false;
    });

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

  #nudgeDial(delta) {
    this.#dialTarget += delta;
    this.#dialPos += delta * 0.35;
    this.#lastInteractionAt = performance.now();
    this.#syncActiveFromDial();
  }

  stepDistrict(delta) {
    const nextIdx = wrapIndex(Math.round(this.#dialTarget) + delta);
    const diff = shortestDelta(this.#dialPos, nextIdx);
    this.#dialTarget = this.#dialPos + diff;
    this.#dialVel = 0;
    this.#selectedPharmacyId = null;
    this.#lastInteractionAt = performance.now();
    this.#setActiveIndex(nextIdx);
    this.#onRipple('blue');
    return ORDERED_DISTRICTS[nextIdx].shortName;
  }

  selectDistrictByIndex(index) {
    const nextIdx = wrapIndex(index);
    const diff = shortestDelta(this.#dialPos, nextIdx);
    this.#dialTarget = this.#dialPos + diff;
    this.#dialVel = 0;
    this.#selectedPharmacyId = null;
    this.#lastInteractionAt = performance.now();
    this.#setActiveIndex(nextIdx);
    this.#onRipple('blue');
  }

  // Kept for compatibility with keyboard/gesture arrows
  cycleFilter(delta) {
    return this.stepDistrict(delta);
  }

  zoomOut() {
    this.#onExit();
    return false;
  }

  // Discrete wave-only control: no jittery continuous hand scrubbing — only clean left/right waves step districts
  handleHandCursor() {
    return null;
  }

  triggerSelect() {
    // Cycle highlighted pharmacy point within the active district
    const district = ORDERED_DISTRICTS[this.#activeIndex];
    if (!district || !district.items.length) return false;
    const idx = district.items.findIndex(p => p.id === this.#selectedPharmacyId);
    const next = district.items[(idx + 1) % district.items.length];
    this.#selectedPharmacyId = next.id;
    this.#lastCalloutKey = '';
    this.#renderCallout();
    this.#onRipple('blue');
    return true;
  }

  #handleCanvasClick(clientX, clientY) {
    const rect = this.#canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    // 1. Check arc ticker district labels
    for (const hit of this.#arcHitTargets) {
      if (Math.hypot(x - hit.x, y - hit.y) < 48) {
        this.selectDistrictByIndex(hit.index);
        return;
      }
    }

    // 2. Check globe district pins
    let bestPin = null;
    let bestDist = 36;
    for (const hit of this.#pinHitTargets) {
      const d = Math.hypot(x - hit.x, y - hit.y);
      if (d < bestDist) {
        bestDist = d;
        bestPin = hit;
      }
    }
    if (bestPin) {
      this.selectDistrictByIndex(bestPin.index);
    }
  }

  #syncActiveFromDial(forceSnap = false) {
    const nearest = wrapIndex(Math.round(this.#dialPos));
    if (forceSnap) {
      const diff = shortestDelta(this.#dialPos, nearest);
      this.#dialTarget = this.#dialPos + diff;
    }
    this.#setActiveIndex(nearest);
  }

  #setActiveIndex(nextIdx) {
    if (nextIdx === this.#activeIndex) return;
    this.#prevDistrictId = ORDERED_DISTRICTS[this.#activeIndex]?.id || null;
    this.#prevFade = 1;
    this.#activeIndex = nextIdx;
    this.#selectedPharmacyId = null;
    this.#revealTriggered = false;
    this.#revealPhase = 0;
    this.#revealLineProgress = 0;
    this.#revealWaveRadius = 0;
    this.#renderCallout();
  }

  #renderCallout() {
    const d = ORDERED_DISTRICTS[this.#activeIndex];
    const key = `${d.id}|${this.#selectedPharmacyId || ''}`;
    if (key === this.#lastCalloutKey) return;
    this.#lastCalloutKey = key;

    this.#calloutBody.replaceChildren();

    const titleRow = el('div', 'callout-head');
    titleRow.append(
      el('h2', 'callout-title', d.name),
      el('span', 'callout-idx mono', `${String(d.index + 1).padStart(2, '0')} / ${DISTRICT_COUNT}`)
    );

    const stats = el('dl', 'callout-stats');
    const addStat = (label, value) => {
      const row = el('div', 'callout-stat-row');
      row.append(el('dt', '', label), el('dd', '', String(value)));
      stats.append(row);
    };
    addStat('Всего аптек:', d.count);
    if (d.productionCount > 0) addStat('Производственных:', d.productionCount);
    if (d.roundTheClockCount > 0) addStat('Круглосуточных (24/7):', d.roundTheClockCount);
    if (d.cleanCities.length > 0) {
      const cityBlock = el('div', 'callout-cities');
      cityBlock.append(
        el('span', 'callout-cities-label', 'Населённые пункты: '),
        el('span', 'callout-cities-val', d.cleanCities.join(', '))
      );
      stats.append(cityBlock);
    }

    // If a specific pharmacy is focused via pinch gesture, show its name, address & phone cleanly
    if (this.#selectedPharmacyId) {
      const sel = d.items.find(p => p.id === this.#selectedPharmacyId);
      if (sel) {
        const detail = el('div', 'callout-selected-detail');
        detail.append(
          el('div', 'callout-detail-addr', formatSettlement(sel.name) + ' · ' + formatSettlement(sel.address)),
          el('div', 'callout-detail-phone mono', sel.phone || 'Справочная: 169')
        );
        this.#calloutBody.append(titleRow, stats, detail);
        return;
      }
    }

    this.#calloutBody.append(titleRow, stats);
  }

  #startLoop() {
    this.#lastFrameAt = performance.now();
    const tick = now => {
      this.#raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - this.#lastFrameAt) / 1000);
      this.#lastFrameAt = now;
      this.#updatePhysics(now, dt);
      this.#render(now / 1000);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  #updatePhysics(now, dt) {
    // Frame-rate-independent magnetic spring snap on the arc ticker
    if (!this.#dragging && (!this.#handScrubActive || now - this.#lastInteractionAt > 260)) {
      if (this.#handScrubActive && now - this.#lastInteractionAt > 260) {
        this.#handScrubActive = false;
        this.#dialTarget = Math.round(this.#dialPos);
      }
      const snapTarget = Math.round(this.#dialTarget);
      this.#dialPos = damp(this.#dialPos, snapTarget, 7.5, dt);
      if (Math.abs(snapTarget - this.#dialPos) < 0.0006) this.#dialPos = snapTarget;
      this.#syncActiveFromDial();
    }

    // Silky frame-rate-independent globe rotation to active district (no zoom-out bounce)
    const active = ORDERED_DISTRICTS[this.#activeIndex];
    const targetLon = active.sLon;
    const targetLat = active.sLat;
    this.#rotLon = damp(this.#rotLon, targetLon, 4.2, dt);
    this.#rotLat = damp(this.#rotLat, targetLat, 4.2, dt);

    const span = Math.max(
      active.bounds.maxLat - active.bounds.minLat,
      (active.bounds.maxLon - active.bounds.minLon) * COS_LAT
    );
    const targetZoom = clamp(5.1 - span * 2.4, 3.7, 5.1);
    this.#globeZoom = damp(this.#globeZoom, targetZoom, 3.4, dt);
    this.#fisheyeMix = 1.0;

    // Smoothly fade out the previous district's blue glow so it never snaps off abruptly
    if (this.#prevFade > 0) {
      this.#prevFade = Math.max(0, this.#prevFade - dt * 2.4);
      if (this.#prevFade === 0) this.#prevDistrictId = null;
    }

    // Wait until the globe has glided close to the new district before dropping the line & igniting the grid
    const angularError = Math.hypot(targetLon - this.#rotLon, targetLat - this.#rotLat);
    if (!this.#revealTriggered && angularError < 0.11) {
      this.#revealTriggered = true;
      this.#revealPhase = 0;
    }

    if (this.#revealTriggered) {
      this.#revealPhase += dt;
      // 1) Smooth cubic-in-out vertical line drop (0.00s -> 0.42s)
      const lineT = clamp(this.#revealPhase / 0.42, 0, 1);
      this.#revealLineProgress = lineT < 0.5
        ? 4 * lineT * lineT * lineT
        : 1 - Math.pow(-2 * lineT + 2, 3) / 2;

      // 2) Slow, graceful wide-feather radial ignition wave expanding from focal point (0.34s -> 2.54s)
      const waveT = clamp((this.#revealPhase - 0.34) / 2.20, 0, 1);
      const waveEase = 1 - Math.pow(1 - waveT, 2.4);
      this.#revealWaveRadius = waveEase * 0.58;
    } else {
      this.#revealLineProgress = damp(this.#revealLineProgress, 0, 10, dt);
      this.#revealWaveRadius = 0;
    }
  }

  // True 3D wide-angle fisheye perspective projection from virtual camera at (0, 0, camD)
  #projectSphere(sLon, sLat, cx, cy, focal, camD, rotLon, rotLat) {
    const lon = sLon - rotLon;
    const cosLat = Math.cos(sLat);
    const x0 = cosLat * Math.sin(lon);
    const y0 = Math.sin(sLat);
    const z0 = cosLat * Math.cos(lon);

    // Tilt around X axis so (rotLon, rotLat) maps to (0, sin(BASE_TILT), cos(BASE_TILT))
    const tilt = BASE_TILT - rotLat;
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);

    const x = x0;
    const y = y0 * cosT + z0 * sinT;
    const z = -y0 * sinT + z0 * cosT;

    const zLimb = 1 / camD;
    if (z <= zLimb + 0.012) {
      return { x: cx, y: cy, z, mag: 0, visible: false };
    }

    const denom = camD - z;
    let sx = (x / denom) * focal;
    let sy = -(y / denom) * focal;

    // Extra convex fisheye lens bulge centered on the spotlight for unmistakable wide-angle feel
    const lensBoost = 1 + this.#fisheyeMix * 0.22 * Math.max(0, z - zLimb);
    sx *= lensBoost;
    sy *= lensBoost;

    const mag = ((camD - 1) / denom) * lensBoost;
    return {
      x: cx + sx,
      y: cy + sy,
      z,
      mag,
      limb: clamp((z - zLimb) / (1 - zLimb), 0, 1),
      visible: true,
    };
  }

  #render(t) {
    const ctx = this.#ctx;
    const w = this.#width;
    const h = this.#height;
    ctx.clearRect(0, 0, w, h);

    // Subtle studio background radial vignette (Image 1 airy light canvas)
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.35, 60, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
    bgGrad.addColorStop(0, '#ffffff');
    bgGrad.addColorStop(0.65, '#f7fafd');
    bgGrad.addColorStop(1, '#eef3f9');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Layout geometry
    const headerBottom = h < 760 ? 156 : 184;
    const arcTopY = headerBottom + 54;
    const arcR = clamp(w * 0.88, 720, 1480);
    const arcCx = w * 0.5;
    const arcCy = arcTopY + arcR;

    // True 3D fisheye camera: closer camD = stronger convex wide-angle fisheye distortion
    const camD = lerp(2.45, 1.32, this.#fisheyeMix);
    const baseScale = clamp(w * 0.68, 520, 1080);
    const focal = baseScale * this.#globeZoom * (camD - 1);
    const globeR = (focal / Math.sqrt(camD * camD - 1)) * (1 + this.#fisheyeMix * 0.04);

    // Keep the active district spotlight rock-steady at ~74% viewport height across all zoom levels
    const targetPinY = Math.max(arcTopY + 265, h * 0.74);
    const pinLensBoost = 1 + this.#fisheyeMix * 0.22 * Math.max(0, Math.cos(BASE_TILT) - 1 / camD);
    const pinOffsetY = (Math.sin(BASE_TILT) / (camD - Math.cos(BASE_TILT))) * focal * pinLensBoost;

    const globeCx = w * 0.5;
    const globeCy = targetPinY + pinOffsetY;
    const globeTopY = globeCy - globeR;

    // 1. Draw the 3D Globe Dome
    this.#drawGlobeBody(ctx, globeCx, globeCy, globeR);

    // 2. Draw Dense Circular Dotted Matrix of Minsk Oblast with radial ignition wave
    const activeDistrict = ORDERED_DISTRICTS[this.#activeIndex];
    this.#drawGlobeDots(ctx, globeCx, globeCy, focal, camD, this.#rotLon, this.#rotLat, activeDistrict);

    // 3. Draw upgraded circular pharmacy nodes, real pharmacy photo avatars, cluster badges (3+), & focal dot
    this.#drawGlobePins(ctx, globeCx, globeCy, focal, camD, this.#rotLon, this.#rotLat, activeDistrict, t);

    // 4. Draw Concentric Arc District Ticker above the globe
    this.#drawArcTicker(ctx, arcCx, arcCy, arcR, arcTopY);

    // 5. Draw dropping Vertical Callout Leader Line into the central focal dot
    this.#drawCalloutLeader(ctx, arcTopY, Math.max(arcTopY + 185, globeTopY));
  }

  #drawGlobeBody(ctx, cx, cy, R) {
    ctx.save();

    // Soft atmospheric shadow halo behind the globe horizon
    const halo = ctx.createRadialGradient(cx, cy, R * 0.94, cx, cy, R * 1.07);
    halo.addColorStop(0, 'rgba(0, 90, 161, 0.08)');
    halo.addColorStop(0.55, 'rgba(11, 132, 200, 0.03)');
    halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.07, Math.PI, Math.PI * 2);
    ctx.fill();

    // Main 3D sphere surface with studio top-light shading
    const sphereGrad = ctx.createRadialGradient(
      cx - R * 0.14,
      cy - R * 0.78,
      R * 0.06,
      cx,
      cy,
      R
    );
    sphereGrad.addColorStop(0, '#ffffff');
    sphereGrad.addColorStop(0.58, '#f8fbfe');
    sphereGrad.addColorStop(0.86, '#edf3fa');
    sphereGrad.addColorStop(1, '#dde8f4');

    ctx.fillStyle = sphereGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // Crisp luminous horizon edge rim
    ctx.strokeStyle = 'rgba(0, 90, 161, 0.12)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, R - 0.5, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();

    ctx.restore();
  }

  #drawGlobeDots(ctx, cx, cy, focal, camD, rotLon, rotLat, activeDistrict) {
    const w = this.#width;
    const h = this.#height;
    const zoomScale = lerp(1, 1.85, clamp((this.#globeZoom - 1) / 3.8, 0, 1));
    const activeId = activeDistrict.id;
    const waveR = this.#revealWaveRadius;
    const hasPrev = this.#prevFade > 0.01;
    const prevF = this.#prevFade * this.#prevFade;

    // Batch ambient, inactive, and settled active dots into single paths (10x faster on laptops)
    const ambientBatch = [];
    const inactiveBatch = [];
    const activeFullBatch = [];
    const transitionDots = [];

    for (const dot of GLOBE_DOTS) {
      const p = this.#projectSphere(dot.sLon, dot.sLat, cx, cy, focal, camD, rotLon, rotLat);
      if (!p.visible || p.x < -12 || p.x > w + 12 || p.y < -12 || p.y > h + 12) continue;

      const fishSize = Math.pow(p.mag, 1.35) * zoomScale;

      if (dot.ambient) {
        ambientBatch.push(p.x, p.y, clamp(0.90 * fishSize, 0.55, 1.9));
        continue;
      }

      if (dot.districtId === activeId) {
        const distFromCenter = Math.hypot(dot.sLon - activeDistrict.sLon, dot.sLat - activeDistrict.sLat);
        const ignite = smoothstep(distFromCenter - 0.02, distFromCenter + 0.18, waveR);
        const r = clamp(lerp(1.25, 2.05, ignite) * fishSize, 0.75, 4.3);
        if (ignite >= 0.98) {
          activeFullBatch.push(p.x, p.y, r);
        } else if (ignite <= 0.02) {
          inactiveBatch.push(p.x, p.y, r);
        } else {
          transitionDots.push(p.x, p.y, r, ignite, p.limb);
        }
      } else if (hasPrev && dot.districtId === this.#prevDistrictId) {
        const r = clamp(lerp(1.25, 2.05, prevF) * fishSize, 0.75, 4.3);
        transitionDots.push(p.x, p.y, r, prevF, p.limb);
      } else {
        inactiveBatch.push(p.x, p.y, clamp(1.25 * fishSize, 0.65, 2.9));
      }
    }

    // 1. Single batched draw for ambient globe dots
    if (ambientBatch.length) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
      ctx.beginPath();
      for (let i = 0; i < ambientBatch.length; i += 3) {
        const x = ambientBatch[i], y = ambientBatch[i + 1], r = ambientBatch[i + 2];
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    // 2. Single batched draw for inactive Minsk Oblast dots
    if (inactiveBatch.length) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.34)';
      ctx.beginPath();
      for (let i = 0; i < inactiveBatch.length; i += 3) {
        const x = inactiveBatch[i], y = inactiveBatch[i + 1], r = inactiveBatch[i + 2];
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    // 3. Single batched draw for fully ignited active district dots
    if (activeFullBatch.length) {
      ctx.fillStyle = 'rgba(0, 98, 174, 0.88)';
      ctx.beginPath();
      for (let i = 0; i < activeFullBatch.length; i += 3) {
        const x = activeFullBatch[i], y = activeFullBatch[i + 1], r = activeFullBatch[i + 2];
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    // 4. Individual smooth-transitioning dots right on the radial wave front
    for (let i = 0; i < transitionDots.length; i += 5) {
      const x = transitionDots[i];
      const y = transitionDots[i + 1];
      const r = transitionDots[i + 2];
      const f = transitionDots[i + 3];
      const limb = transitionDots[i + 4];
      const cr = Math.round(lerp(148, 0, f));
      const cg = Math.round(lerp(163, 98, f));
      const cb = Math.round(lerp(184, 174, f));
      const alpha = lerp(0.34, 0.88, f) * clamp(limb * 1.25, 0.35, 1);
      ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  #drawGlobePins(ctx, cx, cy, focal, camD, rotLon, rotLat, activeDistrict, t) {
    this.#pinHitTargets = [];
    this.#activePinScreen = null;

    // 1. Subtle circular markers for inactive districts (no teardrop pins)
    for (const d of ORDERED_DISTRICTS) {
      const proj = this.#projectSphere(d.sLon, d.sLat, cx, cy, focal, camD, rotLon, rotLat);
      if (!proj.visible || proj.limb < 0.14) continue;

      const isActive = d.id === activeDistrict.id;
      this.#pinHitTargets.push({ index: d.index, x: proj.x, y: proj.y });

      if (isActive) {
        this.#activePinScreen = proj;
        continue;
      }

      if (d.count >= 8) {
        const nr = clamp(3.4 * proj.mag, 2.2, 5.2);
        ctx.fillStyle = `rgba(100, 116, 139, ${(0.34 * proj.limb).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(proj.x, proj.y, nr, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. Project & spatially cluster pharmacies in the active district
    const activePoints = SPHERE_PHARMACIES.filter(p => p.district === activeDistrict.id);
    const projected = [];
    for (const ph of activePoints) {
      const proj = this.#projectSphere(ph.sLon, ph.sLat, cx, cy, focal, camD, rotLon, rotLat);
      if (!proj.visible) continue;
      const distFromCenter = Math.hypot(ph.sLon - activeDistrict.sLon, ph.sLat - activeDistrict.sLat);
      projected.push({ ph, proj, distFromCenter });
    }

    // Cluster nearby pharmacies on screen so dense towns show clean "3+" / "5+" badges
    const clusterRadius = 34;
    const clusters = [];
    for (const item of projected) {
      let placed = false;
      for (const c of clusters) {
        if (Math.hypot(item.proj.x - c.x, item.proj.y - c.y) < clusterRadius) {
          const n = c.items.length;
          c.x = (c.x * n + item.proj.x) / (n + 1);
          c.y = (c.y * n + item.proj.y) / (n + 1);
          c.distFromCenter = Math.min(c.distFromCenter, item.distFromCenter);
          c.mag = Math.max(c.mag, item.proj.mag);
          c.items.push(item.ph);
          placed = true;
          break;
        }
      }
      if (!placed) {
        clusters.push({
          x: item.proj.x,
          y: item.proj.y,
          mag: item.proj.mag,
          distFromCenter: item.distFromCenter,
          items: [item.ph],
        });
      }
    }

    // Pick 2-3 standalone/pair clusters per district to display as rich circular pharmacy avatars
    let avatarSlots = 0;
    const avatarClusterSet = new Set();
    for (const c of clusters) {
      if (c.items.length >= 3) continue;
      if (c.items.some(p => p.isCenter || p.production || p.id === this.#selectedPharmacyId)) {
        avatarClusterSet.add(c);
        avatarSlots++;
      }
    }
    for (const c of clusters) {
      if (avatarSlots >= 3) break;
      if (c.items.length < 3 && !avatarClusterSet.has(c)) {
        avatarClusterSet.add(c);
        avatarSlots++;
      }
    }

    // Draw each pharmacy node / pharmacy avatar / cluster badge, blooming smoothly with the radial wave
    const waveR = this.#revealWaveRadius;
    let centerCluster = null;
    for (const c of clusters) {
      const appear = smoothstep(c.distFromCenter - 0.03, c.distFromCenter + 0.11, waveR);
      if (appear <= 0.01) continue;
      const pop = 0.72 + 0.28 * appear;
      const count = c.items.length;
      const hasSelected = c.items.some(p => p.id === this.#selectedPharmacyId);
      const isAvatar = count < 3 && avatarClusterSet.has(c);

      // Check if a cluster or avatar occupies the district focal point so we don't draw a dot over its label
      if (this.#activePinScreen && Math.hypot(c.x - this.#activePinScreen.x, c.y - this.#activePinScreen.y) < 38) {
        const badgeR = count >= 3
          ? clamp((14 + Math.min(count, 16) * 0.38) * lerp(0.88, 1.12, this.#fisheyeMix), 13, 21)
          : isAvatar
            ? clamp(28 * lerp(0.94, 1.12, this.#fisheyeMix), 25, 33)
            : 9;
        centerCluster = { x: c.x, y: c.y, r: badgeR };
      }

      ctx.save();
      ctx.globalAlpha = appear;
      ctx.translate(c.x, c.y);
      ctx.scale(pop, pop);

      if (count >= 3) {
        // Multi-pharmacy cluster badge ("3+", "5+", "9+")
        const r = clamp((14 + Math.min(count, 16) * 0.38) * lerp(0.88, 1.12, this.#fisheyeMix), 13, 21);
        ctx.fillStyle = 'rgba(0, 90, 161, 0.14)';
        ctx.beginPath();
        ctx.arc(0, 0, r + 5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = hasSelected ? '#0b84c8' : '#005aa1';
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.font = '500 11.5px "IBM Plex Mono", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(`${count}+`, 0, 0.5);
      } else if (isAvatar) {
        // Large circular pharmacy avatar with REAL photo from api.minfarm.by
        const r = clamp(28 * lerp(0.94, 1.12, this.#fisheyeMix), 25, 33);
        const photoUrl = c.items.find(p => p.img)?.img;
        const photoImg = getPharmacyPhoto(photoUrl);

        if (hasSelected) {
          const pulse = r + 6 + Math.sin(t * 5) * 2.5;
          ctx.strokeStyle = 'rgba(0, 90, 161, 0.38)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(0, 0, pulse, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Cheap soft outer halo (zero GPU shadowBlur cost)
        ctx.fillStyle = 'rgba(0, 90, 161, 0.14)';
        ctx.beginPath();
        ctx.arc(0, 2, r + 4.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();

        // Clip real pharmacy photo (or fallback vector) inside circular avatar
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, r - 1.8, 0, Math.PI * 2);
        ctx.clip();

        if (photoImg) {
          const iw = photoImg.naturalWidth;
          const ih = photoImg.naturalHeight;
          const side = Math.min(iw, ih);
          const sx = (iw - side) * 0.5;
          const sy = (ih - side) * 0.5;
          ctx.drawImage(photoImg, sx, sy, side, side, -r, -r, r * 2, r * 2);
        } else {
          const sky = ctx.createLinearGradient(0, -r, 0, r);
          sky.addColorStop(0, '#eaf4fc');
          sky.addColorStop(0.62, '#f8fbfe');
          sky.addColorStop(1, '#dcebf7');
          ctx.fillStyle = sky;
          ctx.fillRect(-r, -r, r * 2, r * 2);

          const arm = r * 0.36;
          const thick = Math.max(2.2, r * 0.16);
          ctx.fillStyle = '#005aa1';
          ctx.beginPath();
          ctx.roundRect(-arm, -thick * 0.5, arm * 2, thick, 1);
          ctx.roundRect(-thick * 0.5, -arm, thick, arm * 2, 1);
          ctx.fill();
        }

        ctx.restore();

        // Crisp white inner rim + corporate-blue outer ring
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(0, 0, r - 0.8, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#005aa1';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, r + 0.5, 0, Math.PI * 2);
        ctx.stroke();

        // Small "2" pill badge if 2 pharmacies share this avatar spot
        if (count === 2) {
          ctx.fillStyle = '#005aa1';
          ctx.beginPath();
          ctx.arc(r * 0.68, -r * 0.68, 6.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.font = '500 8.5px "IBM Plex Mono", Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#ffffff';
          ctx.fillText('2', r * 0.68, -r * 0.68 + 0.5);
        }
      } else {
        // Upgraded grid-dot pharmacy node (crisp layered blue circle, clearly visible above grid dots)
        const r = clamp((count === 2 ? 7.6 : 6.2) * lerp(0.88, 1.18, this.#fisheyeMix), 5.5, 9.5);

        ctx.fillStyle = 'rgba(0, 90, 161, 0.16)';
        ctx.beginPath();
        ctx.arc(0, 0, r + 4, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#0b84c8';
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        if (count === 2) {
          ctx.font = '500 9.5px "IBM Plex Mono", Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#ffffff';
          ctx.fillText('2', 0, 0.5);
        } else {
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    }

    // 3. Central focal target where the vertical leader line lands (calm, no pulse rings)
    if (this.#activePinScreen) {
      if (centerCluster) {
        this.#activePinScreen = {
          ...this.#activePinScreen,
          x: centerCluster.x,
          y: centerCluster.y,
          landOffset: centerCluster.r + 3,
        };
      }
      const { x, y } = this.#activePinScreen;
      const landed = clamp((this.#revealLineProgress - 0.72) / 0.28, 0, 1);

      // Only draw the standalone focal landing dot if no cluster/icon badge already sits there
      if (!centerCluster && landed > 0.02) {
        ctx.save();
        ctx.globalAlpha = landed;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(x, y, 7.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#005aa1';
        ctx.lineWidth = 2.0;
        ctx.stroke();

        ctx.fillStyle = '#005aa1';
        ctx.beginPath();
        ctx.arc(x, y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  #drawArcTicker(ctx, arcCx, arcCy, arcR, arcTopY) {
    this.#arcHitTargets = [];
    const maxVisibleOffset = 5.2;
    const subTicks = 5;

    ctx.save();

    // Subtle hairline guide arc with soft horizontal fade
    const arcGrad = ctx.createLinearGradient(this.#width * 0.06, 0, this.#width * 0.94, 0);
    arcGrad.addColorStop(0, 'rgba(0, 90, 161, 0)');
    arcGrad.addColorStop(0.22, 'rgba(0, 90, 161, 0.09)');
    arcGrad.addColorStop(0.5, 'rgba(0, 90, 161, 0.14)');
    arcGrad.addColorStop(0.78, 'rgba(0, 90, 161, 0.09)');
    arcGrad.addColorStop(1, 'rgba(0, 90, 161, 0)');
    ctx.strokeStyle = arcGrad;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(arcCx, arcCy, arcR, -Math.PI / 2 - 0.66, -Math.PI / 2 + 0.66);
    ctx.stroke();

    // Center 12-o'clock active selection chevron cleanly below the tick line
    ctx.fillStyle = '#005aa1';
    ctx.beginPath();
    ctx.moveTo(arcCx, arcTopY + 22);
    ctx.lineTo(arcCx - 5, arcTopY + 29);
    ctx.lineTo(arcCx + 5, arcTopY + 29);
    ctx.closePath();
    ctx.fill();

    const baseIndex = Math.floor(this.#dialPos);
    const frac = this.#dialPos - baseIndex;

    // Draw radial ticks & district labels along the arc (Image 2 geometry)
    for (let offset = -6; offset <= 6; offset++) {
      const distFloat = offset - frac;
      if (Math.abs(distFloat) > maxVisibleOffset) continue;

      const idx = wrapIndex(baseIndex + offset);
      const district = ORDERED_DISTRICTS[idx];
      const angle = -Math.PI / 2 + distFloat * ARC_STEP_ANGLE;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      const labelR = arcR + 30;
      const lx = arcCx + cosA * labelR;
      const ly = arcCy + sinA * labelR;

      // Smooth fade well before viewport left/right edges so text never clips
      const screenFade = clamp(1 - Math.abs(lx - arcCx) / (this.#width * 0.43), 0, 1);
      const edgeFade = Math.min(clamp(1 - Math.abs(distFloat) / maxVisibleOffset, 0, 1), screenFade);
      if (edgeFade <= 0.02) continue;

      const proximity = clamp(1 - Math.abs(distFloat) / 0.85, 0, 1);

      // Major tick at this district (cleanly below the label)
      const tickInner = arcR - (12 + proximity * 4);
      const tickOuter = arcR + (8 + proximity * 3);

      ctx.strokeStyle = proximity > 0.35
        ? `rgba(0, 90, 161, ${((0.35 + proximity * 0.65) * edgeFade).toFixed(3)})`
        : `rgba(100, 116, 139, ${(0.34 * edgeFade).toFixed(3)})`;
      ctx.lineWidth = 1.2 + proximity * 1.3;
      ctx.beginPath();
      ctx.moveTo(arcCx + cosA * tickInner, arcCy + sinA * tickInner);
      ctx.lineTo(arcCx + cosA * tickOuter, arcCy + sinA * tickOuter);
      ctx.stroke();

      // Minor ticks between this district and the next
      for (let m = 1; m < subTicks; m++) {
        const subFloat = distFloat + m / subTicks;
        if (Math.abs(subFloat) > maxVisibleOffset) continue;
        const subAngle = -Math.PI / 2 + subFloat * ARC_STEP_ANGLE;
        const sc = Math.cos(subAngle);
        const ss = Math.sin(subAngle);
        const subX = arcCx + sc * arcR;
        const subScreenFade = clamp(1 - Math.abs(subX - arcCx) / (this.#width * 0.45), 0, 1);
        const subFade = Math.min(clamp(1 - Math.abs(subFloat) / maxVisibleOffset, 0, 1), subScreenFade);
        if (subFade <= 0.02) continue;
        ctx.strokeStyle = `rgba(100, 116, 139, ${(0.20 * subFade).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(arcCx + sc * (arcR - 6), arcCy + ss * (arcR - 6));
        ctx.lineTo(arcCx + sc * (arcR + 5), arcCy + ss * (arcR + 5));
        ctx.stroke();
      }

      this.#arcHitTargets.push({ index: idx, x: lx, y: ly });

      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(angle + Math.PI / 2);

      const labelText = district.shortName.toUpperCase();
      const fontSize = Math.round(11.5 + proximity * 3.5);
      ctx.font = `${proximity > 0.45 ? 500 : 400} ${fontSize}px Montserrat, Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = proximity > 0.45
        ? `rgba(0, 90, 161, ${((0.45 + proximity * 0.55) * edgeFade).toFixed(3)})`
        : `rgba(71, 85, 105, ${(0.75 * edgeFade).toFixed(3)})`;
      ctx.fillText(labelText, 0, 0);

      ctx.restore();
    }

    ctx.restore();
  }

  #drawCalloutLeader(ctx, arcTopY, globeTopY) {
    if (!this.#activePinScreen) return;
    const pinX = this.#activePinScreen.x;
    const pinY = this.#activePinScreen.y - (this.#activePinScreen.landOffset ?? 8);

    // Leader line drops vertically from the open circle down into the central focal dot
    const lineTopY = clamp(arcTopY + 46, 286, Math.min(pinY - 64, globeTopY - 56));
    const currentEndY = lerp(lineTopY + 4, pinY, this.#revealLineProgress);

    ctx.save();
    ctx.strokeStyle = 'rgba(0, 90, 161, 0.58)';
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.moveTo(pinX, lineTopY + 4);
    ctx.lineTo(pinX, currentEndY);
    ctx.stroke();

    // Open circle dot at top of leader line (signature detail from Image 1)
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#005aa1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(pinX, lineTopY, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Anchor the HTML callout stably beside center so it NEVER wobbles or jumps during rotation
    const calloutW = Math.min(430, this.#width * 0.34);
    const fixedLeft = clamp(this.#width * 0.5 + 26, 28, this.#width - calloutW - 28);
    const fixedTop = clamp(lineTopY - 14, arcTopY + 36, Math.max(arcTopY + 36, globeTopY - 40));

    const calloutAlpha = smoothstep(0.05, 0.45, this.#revealLineProgress);
    this.#callout.style.opacity = calloutAlpha.toFixed(3);
    this.#callout.style.width = `${calloutW.toFixed(0)}px`;
    this.#callout.style.transform = `translate3d(${fixedLeft.toFixed(0)}px, ${fixedTop.toFixed(0)}px, 0)`;
  }
}
