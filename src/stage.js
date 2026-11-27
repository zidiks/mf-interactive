import { AsciiBackground, drawAsciiWave } from './ascii-bg.js';
import { FortuneWheelView } from './fortune-wheel.js';
import { MODULES } from './modules.js';
import { PharmacyMapView } from './pharmacy-map.js';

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
  #toastTimer = null;
  #onOpenTopic;
  #onExitTopic;
  #onResize;
  #lastCursor = null;

  constructor(root, { onOpenTopic, onExitTopic, onResize } = {}) {
    this.root = root;
    this.#onOpenTopic = onOpenTopic || (() => {});
    this.#onExitTopic = onExitTopic || (() => {});
    this.#onResize = onResize || (() => {});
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
      this.#fortuneView = new FortuneWheelView();
      return this.#fortuneView.element;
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
    const incoming = this.#buildScene(topic, 0);
    const { x, y } = viewportCameraOrigin(point, this.width, this.height);
    const distance = Math.hypot(
      Math.max(Math.abs(x), Math.abs(this.width - x)),
      Math.max(Math.abs(y), Math.abs(this.height - y))
    );
    const duration = 960;
    const start = performance.now();
    let previousDraw = -Infinity;

    incoming.style.clipPath = 'circle(0px at ' + x + 'px ' + y + 'px)';
    incoming.style.zIndex = '1';
    this.scenes.append(incoming);
    this.canvas.hidden = true;

    const finish = () => {
      if (!this.#animation) return;
      cancelAnimationFrame(this.#animation.id);
      this.#animation = null;
      incoming.style.removeProperty('clip-path');
      incoming.style.removeProperty('z-index');
      this.canvas.hidden = true;
      this.scenes.replaceChildren(incoming);
      complete();
    };

    const render = now => {
      const progress = Math.min(1, (now - start) / duration);
      if (progress === 1) {
        finish();
        return;
      }
      const adjusted = 0.68 * progress + 0.32 * progress * progress * (3 - 2 * progress);
      const radius = (distance + 110) * adjusted;
      incoming.style.clipPath = 'circle(' + Math.max(0, radius - 10) + 'px at ' + x + 'px ' + y + 'px)';
      if (now - previousDraw >= 28) {
        drawAsciiWave(this.context, x, y, radius, this.width, this.height);
        this.canvas.hidden = false;
        previousDraw = now;
      }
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
