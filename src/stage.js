import { AsciiBackground } from './ascii-bg.js';
import { FortuneWheelView } from './fortune-wheel.js';
import { Info169View } from './info-169.js';
import { MODULES } from './modules.js';
import { OnlinePharmacyView } from './online-pharmacy.js';
import { PharmacyMapView } from './pharmacy-map.js';
import { QrAppView } from './qr-app.js';
import { RxCompareView } from './rx-compare.js';

// Clean editorial circular pulse wave matching the 3D globe map aesthetic (zero ASCII squares!)
function drawSmoothPulseWave(ctx, cx, cy, radius, width, height, progress) {
  ctx.clearRect(0, 0, width, height);
  const fade = Math.max(0, 1 - Math.pow(progress, 2.2));
  if (fade <= 0.01 || radius <= 1) return;

  ctx.save();

  // 1. Soft luminous corporate-blue atmospheric band right on the expanding circle edge
  const bandInner = Math.max(0, radius - 58);
  const bandOuter = radius + 64;
  const glow = ctx.createRadialGradient(cx, cy, bandInner, cx, cy, bandOuter);
  glow.addColorStop(0, 'rgba(0, 90, 161, 0)');
  glow.addColorStop(0.45, `rgba(11, 132, 200, ${(0.18 * fade).toFixed(3)})`);
  glow.addColorStop(0.55, `rgba(56, 163, 232, ${(0.24 * fade).toFixed(3)})`);
  glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, bandOuter, 0, Math.PI * 2);
  ctx.fill();

  // 2. Primary crisp circular wave ring
  ctx.strokeStyle = `rgba(0, 90, 161, ${(0.62 * fade).toFixed(3)})`;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  // 3. Delicate outer concentric echo ring + circular micro-dots along the front (echoing the globe matrix!)
  const outerR = radius + 24;
  ctx.strokeStyle = `rgba(56, 163, 232, ${(0.32 * fade).toFixed(3)})`;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.stroke();

  const dotCount = Math.min(48, Math.max(12, Math.round(radius / 26)));
  ctx.fillStyle = `rgba(0, 98, 174, ${(0.55 * fade).toFixed(3)})`;
  ctx.beginPath();
  for (let i = 0; i < dotCount; i++) {
    const a = (i / dotCount) * Math.PI * 2 + progress * 0.4;
    const dx = cx + Math.cos(a) * (radius + 12);
    const dy = cy + Math.sin(a) * (radius + 12);
    ctx.moveTo(dx + 2.4, dy);
    ctx.arc(dx, dy, 2.4, 0, Math.PI * 2);
  }
  ctx.fill();

  ctx.restore();
}

export const VIEW = { width: 1440, height: 900 };
export const CAMERA_EDGES = ['top', 'right', 'bottom', 'left'];
const edgeNames = { top: 'Сверху', right: 'Справа', bottom: 'Снизу', left: 'Слева' };
const angles = { top: 0, right: 90, bottom: 180, left: -90 };
const defaults = { edge: 'top', offset: 0.5 };
const STORAGE_KEY = 'mf-interactive-camera-point-v1';
const RING_CIRCUMFERENCE = 2 * Math.PI * 22;

export function clampPoint(point) {
  const edge = CAMERA_EDGES.includes(point?.edge) ? point.edge : defaults.edge;
  const offset = Number.isFinite(point?.offset) ? point.offset : defaults.offset;
  return { edge, offset: Math.max(0.06, Math.min(0.94, offset)) };
}

export function cameraOrigin(point, width, height) {
  const { edge, offset } = point;
  const outside = 28;
  const x = edge === 'left' ? -outside : edge === 'right' ? width + outside : width * offset;
  const y = edge === 'top' ? -outside : edge === 'bottom' ? height + outside : height * offset;
  const scale = Math.min(width / VIEW.width, height / VIEW.height);
  return {
    x: (x - (width - VIEW.width * scale) / 2) / scale,
    y: (y - (height - VIEW.height * scale) / 2) / scale,
  };
}

export function viewportCameraOrigin(point, width, height) {
  const { edge, offset } = point;
  const outside = 24;
  return {
    x: edge === 'left' ? -outside : edge === 'right' ? width + outside : width * offset,
    y: edge === 'top' ? -outside : edge === 'bottom' ? height + outside : height * offset,
  };
}

export function restorePoint(value) {
  if (CAMERA_EDGES.includes(value?.edge) && Number.isFinite(value.offset)) return clampPoint(value);
  if (!Number.isFinite(value?.x) || !Number.isFinite(value?.y)) return { ...defaults };
  const distances = [value.y, 1 - value.x, 1 - value.y, value.x];
  const edge = CAMERA_EDGES[distances.indexOf(Math.min(...distances))];
  const offset = edge === 'top' || edge === 'bottom' ? value.x : value.y;
  return clampPoint({ edge, offset });
}

export function readPoint() {
  try {
    return restorePoint(JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    // Kiosk continues without storage.
  }
  return { ...defaults };
}

export function savePoint(point) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(point));
    return true;
  } catch {
    return false;
  }
}

function element(tag, className, copy) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (copy) node.textContent = copy;
  return node;
}

function artwork(name, className, width, height) {
  const image = element('img', className);
  image.src = new URL('art/' + name + '.svg', import.meta.url).href;
  image.alt = '';
  image.width = width;
  image.height = height;
  image.decoding = 'async';
  return image;
}

export class Stage {
  #animation = null;
  #bg = null;
  #mapView = null;
  #fortuneView = null;
  #rxView = null;
  #onlineView = null;
  #info169View = null;
  #qrAppView = null;
  #toastTimer = null;
  #onOpenTopic;
  #onExitTopic;
  #onResize;
  #capturePhoto;
  #lastCursor = null;

  constructor(root, { onOpenTopic, onExitTopic, onResize, capturePhoto } = {}) {
    this.root = root;
    this.#onOpenTopic = onOpenTopic || (() => {});
    this.#onExitTopic = onExitTopic || (() => {});
    this.#onResize = onResize || (() => {});
    this.#capturePhoto = capturePhoto || (() => null);
    this.scenes = root.querySelector('#scenes');
    this.bgCanvas = root.querySelector('#ascii-bg');
    this.canvas = root.querySelector('#pulse');
    this.marker = document.querySelector('#camera-point');
    this.previewMarker = root.querySelector('#camera-preview');
    this.coordinates = root.querySelector('#coordinates');
    this.qrGuide = root.querySelector('#qr-guide');
    this.qrStatus = root.querySelector('#qr-status');
    this.qrProgress = root.querySelector('#qr-progress');
    this.handCursor = root.querySelector('#hand-cursor');
    this.cursorRingFill = root.querySelector('#hand-cursor .ring-fill');
    this.cursorLabel = root.querySelector('#cursor-label');
    this.dockState = root.querySelector('#dock-state');
    this.dockDot = root.querySelector('#dock-dot');
    this.gestureHint = root.querySelector('#gesture-hint');
    this.gestureToast = root.querySelector('#gesture-toast');
    this.context = this.canvas.getContext('2d');
    this.motion = matchMedia('(prefers-reduced-motion: reduce)');
    this.point = defaults;
    this.width = window.innerWidth;
    this.height = window.innerHeight;

    if (this.bgCanvas) {
      this.#bg = new AsciiBackground(this.bgCanvas);
      this.#bg.start();
    }

    const fit = () => {
      this.width = window.innerWidth;
      this.height = window.innerHeight;
      this.canvas.width = this.width;
      this.canvas.height = this.height;
      this.#bg?.resize(this.width, this.height);
      this.setPoint(this.point);
      this.#onResize(this.width, this.height);
    };
    window.addEventListener('resize', fit);
    fit();
    for (const name of ['online', 'rx']) artwork(name, '', 0, 0);
  }

  get mapView() {
    return this.#mapView;
  }

  get fortuneView() {
    return this.#fortuneView;
  }

  get rxView() {
    return this.#rxView;
  }

  get onlineView() {
    return this.#onlineView;
  }

  get info169View() {
    return this.#info169View;
  }

  get qrAppView() {
    return this.#qrAppView;
  }

  setPoint(point) {
    this.point = point;
    const { x, y } = viewportCameraOrigin(point, this.width, this.height);
    this.root.style.setProperty('--x', x + 'px');
    this.root.style.setProperty('--y', y + 'px');
    this.root.style.setProperty('--halo-angle', angles[point.edge] + 'deg');
    this.#bg?.setCameraOrigin(x, y);
    for (const marker of [this.marker, this.previewMarker]) {
      if (!marker) continue;
      marker.dataset.edge = point.edge;
      marker.style.setProperty('--offset', point.offset * 100 + '%');
    }
    this.coordinates.textContent = edgeNames[point.edge] + '  /  ' + (point.offset * 100).toFixed(1) + '%';
  }

  #buildIdleScene() {
    // Pure animated ASCII pharmacy background without center text or bottom pills
    return element('div', 'scene idle');
  }

  #buildInfoModuleScene(topic, step) {
    const scene = element('div', 'scene info-module');
    scene.dataset.topic = topic.id;
    scene.dataset.step = step;

    const header = element('header', 'info-header');
    const h1 = element('h1', 'presence-title', topic.name);
    const dash = element('span', 'presence-kpi-dash info-dash');
    const caption = element(
      'p',
      'presence-sub',
      step === 1 ? 'Интерактивные материалы этого раздела в разработке.' : topic.caption
    );
    header.append(h1, dash, caption);

    const visual = element('div', 'info-visual');
    visual.append(artwork(topic.id, 'info-art', topic.width, 418));

    scene.append(header, visual);
    return scene;
  }

  #buildScene(topic, step) {
    if (this.#mapView) {
      this.#mapView.destroy();
      this.#mapView = null;
    }
    if (this.#fortuneView) {
      this.#fortuneView.destroy();
      this.#fortuneView = null;
    }
    if (this.#rxView) {
      this.#rxView.destroy();
      this.#rxView = null;
    }
    if (this.#onlineView) {
      this.#onlineView.destroy();
      this.#onlineView = null;
    }
    if (this.#info169View) {
      this.#info169View.destroy();
      this.#info169View = null;
    }
    if (this.#qrAppView) {
      this.#qrAppView.destroy();
      this.#qrAppView = null;
    }
    if (!topic) {
      this.#bg?.setDimmed(false);
      this.#bg?.start();
      return this.#buildIdleScene();
    }
    this.#bg?.setDimmed(true);
    this.#bg?.stop();
    if (topic.interactive === 'map') {
      this.#mapView = new PharmacyMapView({
        onRipple: palette => {
          if (this.#lastCursor) this.#bg?.addRipple(this.#lastCursor.x, this.#lastCursor.y, palette);
        },
        onExit: () => this.#onExitTopic(),
      });
      return this.#mapView.element;
    }
    if (topic.interactive === 'fortune') {
      this.#fortuneView = new FortuneWheelView({ superFirst: Boolean(topic.superFirst) });
      return this.#fortuneView.element;
    }
    if (topic.interactive === 'rx') {
      this.#rxView = new RxCompareView();
      return this.#rxView.element;
    }
    if (topic.interactive === 'online') {
      this.#onlineView = new OnlinePharmacyView({
        capturePhoto: () => this.#capturePhoto(),
      });
      return this.#onlineView.element;
    }
    if (topic.interactive === 'info169') {
      this.#info169View = new Info169View();
      return this.#info169View.element;
    }
    if (topic.interactive === 'qrapp') {
      this.#qrAppView = new QrAppView();
      return this.#qrAppView.element;
    }
    return this.#buildInfoModuleScene(topic, step);
  }

  show(topic, step = 0) {
    this.scenes.replaceChildren(this.#buildScene(topic, step));
  }

  setCameraActive(active) {
    if (this.marker) this.marker.dataset.active = String(active);
  }

  setCard(pose, progress = 0) {
    this.root.dataset.qr = pose ? (progress === 1 ? 'ready' : 'holding') : 'idle';
    this.qrGuide.setAttribute('aria-hidden', String(!pose));
    this.qrProgress.value = progress;
    if (!pose) return;
    const style = this.qrGuide.style;
    style.setProperty('--card-x', pose.x + 'px');
    style.setProperty('--card-y', pose.y + 'px');
    style.setProperty('--card-tilt', pose.tilt + 'deg');
    style.setProperty('--card-scale', pose.scale);
    const label = progress === 1 ? 'QR распознан' : 'QR в кадре · задержите';
    if (this.qrStatus.textContent !== label) this.qrStatus.textContent = label;
  }

  setHandCursor(state, snap) {
    if (!state?.present || !state.cursor) {
      this.handCursor.hidden = true;
      this.#lastCursor = null;
      this.#bg?.setCursor(null);
      return;
    }

    const x = snap ? snap.x : state.cursor.x;
    const y = snap ? snap.y : state.cursor.y;
    this.#lastCursor = { x, y };
    this.#bg?.setCursor({ x, y });

    this.handCursor.hidden = false;
    this.handCursor.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    this.handCursor.dataset.mode = state.mode;
    this.handCursor.dataset.snapped = String(Boolean(snap));

    const progress = state.mode === 'fist' ? state.backProgress : (snap?.dwellProgress || 0);
    const offset = RING_CIRCUMFERENCE * (1 - progress);
    this.cursorRingFill.style.strokeDasharray = String(RING_CIRCUMFERENCE);
    this.cursorRingFill.style.strokeDashoffset = String(offset);

    const label = state.mode === 'fist'
      ? 'Назад'
      : state.mode === 'pinch'
        ? 'Выбор'
        : (snap?.label || '');
    if (this.cursorLabel.textContent !== label) this.cursorLabel.textContent = label;
  }

  setDockStatus(stateText, hintText, tone = 'ready') {
    this.dockDot.dataset.tone = tone;
    if (this.dockState.textContent !== stateText) this.dockState.textContent = stateText;
    if (this.gestureHint.textContent !== hintText) this.gestureHint.textContent = hintText;
  }

  flashGesture(text, palette = 'blue') {
    if (!text) return;
    this.gestureToast.textContent = text;
    this.gestureToast.dataset.palette = palette;
    this.gestureToast.hidden = false;
    this.gestureToast.classList.remove('pop');
    void this.gestureToast.offsetWidth;
    this.gestureToast.classList.add('pop');
    if (this.#lastCursor) this.#bg?.addRipple(this.#lastCursor.x, this.#lastCursor.y, palette);
    clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => {
      this.gestureToast.hidden = true;
    }, 1150);
  }

  transition(topic, point, complete) {
    this.finishTransition();
    const outgoing = [...this.scenes.children];
    const incoming = this.#buildScene(topic, 0);
    const { x, y } = viewportCameraOrigin(point, this.width, this.height);
    const distance = Math.hypot(
      Math.max(Math.abs(x), Math.abs(this.width - x)),
      Math.max(Math.abs(y), Math.abs(this.height - y))
    );
    const duration = 1150;
    const start = performance.now();

    // Ensure incoming sits strictly above outgoing and expands cleanly from camera point
    for (const node of outgoing) {
      node.style.zIndex = '0';
      node.style.opacity = '1';
    }
    incoming.style.clipPath = `circle(0px at ${x}px ${y}px)`;
    incoming.style.zIndex = '2';
    this.scenes.append(incoming);
    this.canvas.hidden = false;

    const finish = () => {
      if (!this.#animation) return;
      cancelAnimationFrame(this.#animation.id);
      this.#animation = null;
      incoming.style.removeProperty('clip-path');
      incoming.style.removeProperty('z-index');
      this.context?.clearRect(0, 0, this.width, this.height);
      this.canvas.hidden = true;
      this.scenes.replaceChildren(incoming);
      complete();
    };

    const render = now => {
      const progress = Math.min(1, (now - start) / duration);
      if (progress >= 1) {
        finish();
        return;
      }
      // Smooth cinematic easeInOutCubic wave: clearly visible sweep from camera point across the full viewport
      const eased = progress < 0.5
        ? 4 * progress * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 3) / 2;
      const radius = (distance + 60) * eased;
      incoming.style.clipPath = `circle(${radius.toFixed(1)}px at ${x}px ${y}px)`;

      drawSmoothPulseWave(this.context, x, y, radius, this.width, this.height, progress);
      this.#animation.id = requestAnimationFrame(render);
    };

    this.#animation = { id: null, finish };
    if (this.motion.matches || !this.context) finish();
    else this.#animation.id = requestAnimationFrame(render);
  }

  finishTransition() {
    this.#animation?.finish();
  }
}
