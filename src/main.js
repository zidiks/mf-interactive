import { Camera } from './camera.js';
import { GestureEngine } from './gestures.js';
import { CardReader, MODULES, moduleForCode } from './modules.js';
import { CAMERA_EDGES, clampPoint, readPoint, savePoint, Stage } from './stage.js';

const root = document.querySelector('#stage');
const message = root.querySelector('#message');
const calibration = root.querySelector('#calibration');
const diagnostics = root.querySelector('#diagnostics');
const debugCanvas = root.querySelector('#debug-canvas');
const debugCtx = debugCanvas?.getContext('2d');
const debugDot = root.querySelector('#debug-dot');
const debugMode = root.querySelector('#debug-mode');
const gestures = new GestureEngine({ width: window.innerWidth, height: window.innerHeight });
const card = new CardReader();
const status = { camera: 'loading', vision: 'pending', hands: 'pending' };
const CARD_CONFIRMED_MS = 80;
const QR_MISS_GRACE_MS = 420;
const BUTTON_DWELL_MS = 680;
const cameraMessages = {
  denied: 'Разрешите доступ к камере в браузере и обновите страницу.',
  unavailable: 'Камера недоступна. Подключите камеру к ноутбуку.',
  failed: 'Не удалось открыть камеру. Проверьте запуск стенда и разрешения браузера.',
};

let point = readPoint();
let draft = null;
let topic = null;
let step = 0;
let currentMode = 'idle';
let noticeTimer = null;
let cardLaunchTimer = null;
let lastHandState = null;
let lastMotionState = null;
let lastRxHands = [];
let lastRxGrabState = null;
let lastOnlineGesture = null;
let lastQrDebug = '';
let lastQrHitAt = -Infinity;
let lastQrPose = null;
let lastWaveFlash = '';
let lastWaveFlashUntil = 0;
let hoveredButton = null;
let buttonDwellStart = 0;

const stage = new Stage(root, {
  onOpenTopic: next => openTopic(next),
  onExitTopic: () => exitToIdle(),
  onResize: (w, h) => {
    gestures.width = w;
    gestures.height = h;
  },
  capturePhoto: () => camera.capturePortrait(lastMotionState?.person),
});

function clearHoveredButton() {
  if (hoveredButton) {
    hoveredButton.classList.remove('hand-hover');
    hoveredButton = null;
  }
  buttonDwellStart = 0;
}

function resetCardFeedback(resetReader = false) {
  if (cardLaunchTimer !== null) {
    clearTimeout(cardLaunchTimer);
    cardLaunchTimer = null;
    resetReader = true;
  }
  if (resetReader) card.reset();
  camera.setCardTracking(false);
  stage.setCard(null);
}

function setStatus(kind, value, detail) {
  if (status[kind] === value) return;
  status[kind] = value;
  root.dataset[kind] = value;
  if (detail && value === 'error') {
    console.warn(kind, detail);
  }
  if ((kind === 'hands' && value === 'error') || (kind === 'camera' && value !== 'ready')) {
    gestures.reset();
    lastHandState = null;
    clearHoveredButton();
    stage.setHandCursor(null, null);
  }
  if ((kind === 'camera' && value !== 'ready') || (kind === 'vision' && value === 'error')) {
    resetCardFeedback(true);
  }
  renderFeedback();
}

function renderFeedback() {
  const isCalibration = currentMode === 'calibration';
  const cardVisible = root.dataset.qr !== 'idle';
  const handPresent = Boolean(lastHandState?.present) && !cardVisible;

  stage.setCameraActive(currentMode === 'transition' || handPresent || cardVisible);

  // Dock status & contextual micro-hints
  let dockText = 'Ожидание камеры';
  let dockTone = 'muted';
  if (status.camera === 'ready') {
    if (cardVisible) {
      dockText = 'QR-карточка в кадре';
      dockTone = 'active';
    } else if (handPresent) {
      dockText = lastHandState.mode === 'pinch'
        ? 'Щипок · выбор'
        : lastHandState.mode === 'fist'
          ? 'Кулак · назад'
          : 'Ладонь активна';
      dockTone = 'active';
    } else if (status.hands === 'ready') {
      dockText = 'Жесты и QR активны';
      dockTone = 'ready';
    } else {
      dockText = 'Загрузка трекинга рук…';
      dockTone = 'ready';
    }
  } else if (status.camera !== 'loading') {
    dockText = 'Демо-режим (мышь и клавиши)';
    dockTone = 'muted';
  }

  let hintText = 'QR-карточка · ладонь курсор · щипок открыть';
  if (currentMode === 'module' && topic?.interactive === 'map') {
    hintText = 'рука влево/вправо · прокрутка районов · щипок · точки · кулак / ↑ выход';
  } else if (currentMode === 'module') {
    hintText = '← → экраны · кулак или ↑ на главную';
  }
  stage.setDockStatus(dockText, hintText, dockTone);

  const warning = cameraMessages[status.camera] ||
    (status.vision === 'error' ? 'Обработка камеры недоступна. Перезапустите стенд.' : '');
  const diagnosticText = warning ?
    warning + (status.camera === 'denied' ? ' Клавиша R повторяет попытку.' : '') :
    status.hands === 'error' ? 'Жесты недоступны. Считывание QR работает.' :
      status.camera === 'ready' ? 'Камера подключена.' : 'Ожидание камеры.';
  if (diagnostics.textContent !== diagnosticText) diagnostics.textContent = diagnosticText;
  if (noticeTimer) return;
  message.hidden = true;
}

function setMode(mode) {
  currentMode = mode;
  root.dataset.mode = mode;
  calibration.hidden = mode !== 'calibration';
  stage.scenes.inert = mode === 'calibration';
  resetCardFeedback(mode === 'calibration');
  gestures.reset();
  lastHandState = null;
  clearHoveredButton();
  stage.setHandCursor(null, null);
  camera.setMode(mode === 'calibration' || mode === 'transition' ? 'off' : 'interactive');
  renderFeedback();
}

function openTopic(next) {
  if (!next) return;
  topic = next;
  step = 0;
  lastRxHands = [];
  lastRxGrabState = null;
  lastOnlineGesture = null;
  clearHoveredButton();
  setMode('transition');
  const isHybridTopic = next.interactive === 'online' || next.interactive === 'info169' || next.interactive === 'qrapp';
  camera.setVisionMode(
    next.interactive === 'rx'
      ? 'hand-grab'
      : isHybridTopic
        ? 'hybrid'
        : 'pose',
    next.interactive === 'fortune' ? 'spin' : 'scroll'
  );
  camera.prepareHands();
  stage.transition(topic, point, () => {
    setMode('module');
    // Post-entry safety shield on Fortune Wheel so lowering the QR-card arm never triggers an accidental spin!
    if (topic?.interactive === 'fortune') {
      camera.deferHands(performance.now() + 1400);
    }
  });
}

function exitToIdle() {
  if (!topic) return;
  topic = null;
  step = 0;
  lastRxHands = [];
  lastRxGrabState = null;
  card.reset();
  clearHoveredButton();
  camera.setVisionMode('pose');
  stage.show(null);
  setMode('idle');
  stage.flashGesture('↑ Главный экран', 'blue');
}

function hitTestInteractiveButton(stageCursor, now) {
  if (!stageCursor) {
    clearHoveredButton();
    return null;
  }
  const clientX = stageCursor.x;
  const clientY = stageCursor.y;

  const buttons = [...stage.scenes.querySelectorAll('[data-interactive="true"]:not([hidden])')];
  let best = null;
  let bestDist = 42;
  for (const btn of buttons) {
    const r = btn.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const dx = Math.max(r.left - clientX, 0, clientX - r.right);
    const dy = Math.max(r.top - clientY, 0, clientY - r.bottom);
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) {
      bestDist = dist;
      best = { btn, rect: r };
    }
  }

  if (!best) {
    clearHoveredButton();
    return null;
  }

  if (hoveredButton !== best.btn) {
    clearHoveredButton();
    hoveredButton = best.btn;
    hoveredButton.classList.add('hand-hover');
    buttonDwellStart = now;
  }

  const dwellProgress = Math.min(1, (now - buttonDwellStart) / BUTTON_DWELL_MS);
  return {
    btn: best.btn,
    snap: {
      x: best.rect.left + best.rect.width / 2,
      y: best.rect.top + best.rect.height / 2,
      dwellProgress,
      label: best.btn.textContent.trim().slice(0, 26),
    },
  };
}

function readSample({ kind, time, result }) {
  if ((currentMode !== 'idle' && currentMode !== 'module') || cardLaunchTimer !== null) return;

  if (kind === 'qr') {
    if (result?.code) {
      lastQrDebug = result.code;
      lastQrHitAt = time;
      lastQrPose = result.pose;
      const recognized = moduleForCode(result.code);
      const accepted = card.read(result.code, time);
      const isHomeQr = recognized?.id === 'home';
      const actionable = Boolean(
        recognized && (
          isHomeQr
            ? Boolean(topic)
            : (recognized.id !== topic?.id || (Boolean(recognized.superFirst) && !stage.fortuneView?.superFirstPending))
        )
      );
      camera.setCardTracking(actionable);
      stage.setCard(actionable ? result.pose : null, actionable ? card.progress : 0);
      if (recognized) camera.deferHands(time + 550);
      if (accepted && actionable) {
        cardLaunchTimer = setTimeout(() => {
          cardLaunchTimer = null;
          if (accepted.id === 'home') exitToIdle();
          else openTopic(accepted);
        }, CARD_CONFIRMED_MS);
      }
      renderFeedback();
    } else if (time - lastQrHitAt > QR_MISS_GRACE_MS) {
      // Only reset QR hold after 420ms of consecutive misses (tolerates phone screen glare/autofocus flicker!)
      card.read(null, time);
      camera.setCardTracking(false);
      stage.setCard(null, 0);
      renderFeedback();
    }
    return;
  }

  if (time - card.lastSeenAt < 500 || currentMode !== 'module') return;

  if (kind === 'hand-grab') {
    lastRxHands = Array.isArray(result) ? result : [];
    if (stage.rxView) {
      lastRxGrabState = stage.rxView.handleHandSample(lastRxHands, time);
    } else if (stage.onlineView || stage.info169View || stage.qrAppView) {
      const hybridView = stage.onlineView || stage.info169View || stage.qrAppView;
      lastOnlineGesture = hybridView.handleHandSample(lastRxHands, time);
      if (lastOnlineGesture?.fired === 'up' || lastOnlineGesture?.fired === 'down') {
        lastWaveFlash = lastOnlineGesture.fired === 'up' ? 'WAVE ↑' : 'WAVE ↓';
        lastWaveFlashUntil = time + 650;
      } else if (lastOnlineGesture?.fired === 'next') {
        lastWaveFlash = stage.info169View ? '📞 CALL 169' : stage.qrAppView ? '👍 OPEN' : '👍 NEXT STEP';
        lastWaveFlashUntil = time + 900;
      } else if (lastOnlineGesture?.fired === 'back') {
        lastWaveFlash = '✊ BACK';
        lastWaveFlashUntil = time + 900;
      }
    }
    return;
  }

  if (kind === 'pose') {
    lastMotionState = result;
    const cmd = result?.command;
    const speed = result?.speed ?? 0.55;
    if (cmd === 'left' || cmd === 'right') {
      const pct = Math.round(speed * 100);
      lastWaveFlash = (cmd === 'left' ? 'WAVE ← ' : 'WAVE → ') + `${pct}%`;
      lastWaveFlashUntil = time + 900;
      if (currentMode === 'module' && stage.mapView) {
        stage.mapView.stepDistrict(cmd === 'left' ? 1 : -1);
      } else if (currentMode === 'module' && stage.fortuneView) {
        const started = stage.fortuneView.spin(cmd === 'left' ? -1 : 1, speed);
        if (started) {
          // Pause pose tracking during the entire spin + 1.5s celebration window (saves 100% GPU + prevents accidental re-spin!)
          camera.deferHands(time + stage.fortuneView.spinDuration + 1500);
          camera.resetWaveTracker();
        }
      } else if (currentMode === 'module' && stage.onlineView) {
        if (stage.onlineView.canAcceptWave(time)) {
          stage.onlineView.stepVertical(cmd === 'left' ? 1 : -1);
        }
      } else if (currentMode === 'module' && stage.info169View) {
        if (stage.info169View.canAcceptWave(time)) {
          stage.info169View.stepScenario(cmd === 'left' ? 1 : -1);
        }
      } else if (currentMode === 'module' && stage.qrAppView) {
        if (stage.qrAppView.canAcceptWave(time)) {
          stage.qrAppView.stepItem(cmd === 'left' ? 1 : -1);
        }
      } else if (currentMode === 'module' && topic) {
        const nextStep = cmd === 'left' ? 1 : 0;
        if (nextStep !== step) {
          step = nextStep;
          stage.show(topic, step);
        }
      }
    } else if (cmd === 'up' || cmd === 'down') {
      const pct = Math.round(speed * 100);
      if (currentMode === 'module' && stage.onlineView) {
        if (stage.onlineView.canAcceptWave(time)) {
          lastWaveFlash = (cmd === 'up' ? 'WAVE ↑ ' : 'WAVE ↓ ') + `${pct}%`;
          lastWaveFlashUntil = time + 900;
          stage.onlineView.stepVertical(cmd === 'up' ? 1 : -1);
        }
      } else {
        lastWaveFlash = (cmd === 'up' ? 'WAVE ↑ ' : 'WAVE ↓ ') + `${pct}%`;
        lastWaveFlashUntil = time + 900;
      }
    }
    return;
  }
}

const camera = new Camera({ onSample: readSample, onStatus: setStatus });

// Bottom-left live camera + MediaPipe hand landmarks debug overlay
const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

let lastDebugFrame = 0;
function renderCameraDebug(now) {
  requestAnimationFrame(renderCameraDebug);
  if (!debugCtx || currentMode === 'calibration' || now - lastDebugFrame < 50) return;
  lastDebugFrame = now;

  const w = debugCanvas.width;
  const h = debugCanvas.height;
  debugCtx.clearRect(0, 0, w, h);

  if (camera.ready && camera.video.videoWidth > 0) {
    const vid = camera.video;
    const vw = vid.videoWidth;
    const vh = vid.videoHeight;
    // Draw mirrored cover video frame
    const scale = Math.max(w / vw, h / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const dx = (w - dw) * 0.5;
    const dy = (h - dh) * 0.5;
    debugCtx.save();
    debugCtx.translate(w, 0);
    debugCtx.scale(-1, 1);
    debugCtx.drawImage(vid, dx, dy, dw, dh);
    debugCtx.restore();

    // Subtle dark scrim for landmark contrast
    debugCtx.fillStyle = 'rgba(15, 23, 42, 0.18)';
    debugCtx.fillRect(0, 0, w, h);
  } else {
    debugCtx.fillStyle = '#0f172a';
    debugCtx.fillRect(0, 0, w, h);
    debugCtx.font = '400 11px "IBM Plex Mono", Consolas, monospace';
    debugCtx.textAlign = 'center';
    debugCtx.textBaseline = 'middle';
    debugCtx.fillStyle = 'rgba(148, 163, 184, 0.78)';
    debugCtx.fillText(status.camera === 'loading' ? 'КАМЕРА ЗАГРУЖАЕТСЯ…' : 'КАМЕРА НЕ ПОДКЛЮЧЕНА', w * 0.5, h * 0.5);
  }

  // Draw active detection frame guide + live ROI zoom box & GPU/ms telemetry
  debugCtx.strokeStyle = 'rgba(56, 163, 232, 0.28)';
  debugCtx.lineWidth = 1;
  debugCtx.strokeRect(w * 0.14, h * 0.14, w * 0.72, h * 0.72);

  const tel = camera.telemetry;
  if (tel.activeRoi && camera.ready) {
    const r = tel.activeRoi;
    debugCtx.save();
    debugCtx.setLineDash([4, 3]);
    debugCtx.strokeStyle = 'rgba(34, 197, 94, 0.85)';
    debugCtx.lineWidth = 1.4;
    debugCtx.strokeRect(r.mirX * w, r.mirY * h, r.mirW * w, r.mirH * h);
    debugCtx.restore();
  }
  if (tel.delegate && tel.fps > 0 && camera.ready) {
    const badge = `${tel.delegate} ${tel.ms}ms · ${tel.fps}fps${tel.roiActive ? ' · ROI' : ''}`;
    debugCtx.font = '500 9.5px "IBM Plex Mono", Consolas, monospace';
    debugCtx.textAlign = 'right';
    debugCtx.textBaseline = 'top';
    debugCtx.fillStyle = 'rgba(15, 23, 42, 0.58)';
    const bw = debugCtx.measureText(badge).width + 10;
    debugCtx.fillRect(w - bw - 6, 5, bw, 15);
    debugCtx.fillStyle = tel.delegate === 'GPU' ? '#7dd3fc' : '#fde68a';
    debugCtx.fillText(badge, w - 11, 8);
  }

  // Draw upper-body pose skeleton in pose & hybrid ('online') modes
  const pose = lastMotionState;
  const person = pose?.person;
  const isHybridDebug = topic?.interactive === 'online' || topic?.interactive === 'info169' || topic?.interactive === 'qrapp';
  if (topic?.interactive !== 'rx' && person && camera.ready) {
    const dim = isHybridDebug ? 0.55 : 1;
    const line = (a, b, color, lw = 2) => {
      if (!a || !b || a.v < 0.35 || b.v < 0.35) return;
      debugCtx.strokeStyle = color;
      debugCtx.lineWidth = lw;
      debugCtx.beginPath();
      debugCtx.moveTo(a.x * w, a.y * h);
      debugCtx.lineTo(b.x * w, b.y * h);
      debugCtx.stroke();
    };
    const dot = (p, r, fill, stroke = null) => {
      if (!p || p.v < 0.35) return;
      debugCtx.fillStyle = fill;
      debugCtx.beginPath();
      debugCtx.arc(p.x * w, p.y * h, r, 0, Math.PI * 2);
      debugCtx.fill();
      if (stroke) {
        debugCtx.strokeStyle = stroke;
        debugCtx.lineWidth = 1.4;
        debugCtx.stroke();
      }
    };

    debugCtx.save();
    debugCtx.globalAlpha = dim;
    line(person.leftShoulder, person.rightShoulder, 'rgba(148, 163, 184, 0.7)', 1.8);
    line(person.leftShoulder, person.leftElbow, 'rgba(56, 163, 232, 0.9)', 2);
    line(person.leftElbow, person.leftWrist, 'rgba(56, 163, 232, 0.95)', 2.4);
    line(person.rightShoulder, person.rightElbow, 'rgba(56, 163, 232, 0.9)', 2);
    line(person.rightElbow, person.rightWrist, 'rgba(56, 163, 232, 0.95)', 2.4);
    dot(person.nose, 3.2, 'rgba(148, 163, 184, 0.55)');
    dot(person.leftShoulder, 3, '#94a3b8');
    dot(person.rightShoulder, 3, '#94a3b8');
    dot(person.leftElbow, 3, '#38a3e8');
    dot(person.rightElbow, 3, '#38a3e8');
    dot(person.leftWrist, pose.activeHand === 'left' ? 5.5 : 4.2, '#ffffff', '#0b84c8');
    dot(person.rightWrist, pose.activeHand === 'right' ? 5.5 : 4.2, '#ffffff', '#0b84c8');
    debugCtx.restore();
  }

  // In RX or hybrid modules: draw 21-point hand skeleton & gesture status in debug window
  if (topic?.interactive === 'rx' || isHybridDebug) {
    const hand = lastRxHands[0] || null;
    if (hand?.points?.length === 21 && camera.ready) {
      const pts = hand.points;
      const isThumbUp = (hand.thumbUp ?? 0) >= 0.45;
      const isFist = !isThumbUp && (hand.fist ?? 0) >= 0.46 && (hand.open ?? 0) < 0.45;
      debugCtx.strokeStyle = isThumbUp
        ? '#22c55e'
        : lastRxGrabState?.grabbed
          ? '#38a3e8'
          : isFist
            ? '#ffffff'
            : 'rgba(56, 163, 232, 0.85)';
      debugCtx.lineWidth = 1.6;
      debugCtx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        debugCtx.moveTo(pts[a][0] * w, pts[a][1] * h);
        debugCtx.lineTo(pts[b][0] * w, pts[b][1] * h);
      }
      debugCtx.stroke();
      for (let i = 0; i < pts.length; i++) {
        debugCtx.fillStyle = (i === 4 || i === 8 || i === 12 || i === 16 || i === 20) ? '#ffffff' : '#38a3e8';
        debugCtx.beginPath();
        debugCtx.arc(pts[i][0] * w, pts[i][1] * h, 2.3, 0, Math.PI * 2);
        debugCtx.fill();
      }
    }

    const qrRecent = now - lastQrHitAt < 900;
    if (isHybridDebug) {
      const og = lastOnlineGesture;
      const waveRecent = now < lastWaveFlashUntil;
      const tone = qrRecent || waveRecent || (og?.holdProgress ?? 0) > 0 || hand ? 'active' : status.camera === 'ready' ? 'ready' : 'muted';
      if (debugDot.dataset.tone !== tone) debugDot.dataset.tone = tone;
      const label = qrRecent
        ? `QR · ${lastQrDebug.slice(0, 18)}`
        : waveRecent
          ? lastWaveFlash
          : (og?.holdProgress ?? 0) > 0.02
            ? `${og.holdType === 'next' ? '👍 NEXT' : '✊ BACK'} · ${Math.round(og.holdProgress * 100)}%`
            : hand
              ? 'HAND · ←→ / 👍 / ✊'
              : status.camera === 'ready'
                ? 'WAVE ←→ · 👍 NEXT · ✊ BACK'
                : `CAM · ${status.camera.toUpperCase()}`;
      if (debugMode.textContent !== label) debugMode.textContent = label;
      return;
    }

    const g = lastRxGrabState;
    const tone = qrRecent || g?.grabbed || (g?.progress ?? 0) > 0 || hand ? 'active' : status.camera === 'ready' ? 'ready' : 'muted';
    if (debugDot.dataset.tone !== tone) debugDot.dataset.tone = tone;
    const label = qrRecent
      ? `QR · ${lastQrDebug.slice(0, 18)}`
      : g?.grabbed
        ? 'GRABBED · DRAG ← →'
        : (g?.progress ?? 0) > 0.01
          ? `FIST HOLD · ${Math.round(g.progress * 100)}%`
          : g?.palmCentered
            ? 'PALM CENTER · FIST 1.2S'
            : status.camera === 'ready'
              ? 'SHOW PALM IN CENTER'
              : `CAM · ${status.camera.toUpperCase()}`;
    if (debugMode.textContent !== label) debugMode.textContent = label;
    return;
  }

  // Update bottom debug status label
  const waveActive = now < lastWaveFlashUntil;
  const qrRecent = now - lastQrHitAt < 900;
  const tone = waveActive || qrRecent || person ? 'active' : status.camera === 'ready' ? 'ready' : 'muted';
  if (debugDot.dataset.tone !== tone) debugDot.dataset.tone = tone;
  const label = qrRecent
    ? `QR · ${lastQrDebug.slice(0, 18)}`
    : waveActive
      ? lastWaveFlash
      : status.camera === 'ready'
        ? (status.hands === 'error'
          ? 'POSE ERR'
          : status.hands !== 'ready'
            ? 'POSE LOADING…'
            : pose?.state === 'recovering'
              ? 'RETURN IGNORED…'
              : person
                ? 'POSE LOCKED · WAVE'
                : 'POSE READY · STEP IN')
        : `CAM · ${status.camera.toUpperCase()}`;
  if (debugMode.textContent !== label) debugMode.textContent = label;
}
requestAnimationFrame(renderCameraDebug);

function openCalibration() {
  stage.finishTransition();
  draft = { ...point };
  setMode('calibration');
  stage.setPoint(draft);
}

function closeCalibration(commit) {
  if (commit) point = draft;
  draft = null;
  stage.setPoint(point);
  setMode(topic ? 'module' : 'idle');
  if (commit && !savePoint(point)) {
    message.textContent = 'Точка сохранена до закрытия страницы.';
    message.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      renderFeedback();
    }, 3800);
  }
}

const arrows = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0],
  ArrowUp: [0, -1], ArrowDown: [0, 1],
};

document.addEventListener('keydown', event => {
  if (event.code === 'KeyK' && event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey) {
    event.preventDefault();
    if (!event.repeat) {
      if (draft) closeCalibration(false);
      else openCalibration();
    }
    return;
  }

  if (draft) {
    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      const index = CAMERA_EDGES.indexOf(draft.edge) + (event.shiftKey ? -1 : 1);
      draft = { ...draft, edge: CAMERA_EDGES.at(index % CAMERA_EDGES.length) };
      stage.setPoint(draft);
    } else if (Object.hasOwn(arrows, event.key)) {
      event.preventDefault();
      const [dx, dy] = arrows[event.key];
      const amount = event.shiftKey ? 0.05 : 0.01;
      const horizontal = draft.edge === 'top' || draft.edge === 'bottom';
      draft = clampPoint({ ...draft, offset: draft.offset + (horizontal ? dx : dy) * amount });
      stage.setPoint(draft);
    } else if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault();
      closeCalibration(event.key === 'Enter');
    } else if (event.code === 'KeyR' && status.camera !== 'ready') {
      camera.start();
    }
    return;
  }

  // Convenient keyboard shortcuts for testing & kiosk control
  if (event.key === '1') openTopic(MODULES[0]);
  else if (event.key === '2') openTopic(MODULES[1]);
  else if (event.key === '3') openTopic(MODULES[2]);
  else if (event.key === '4') openTopic(MODULES[3]);
  else if (event.key === '5') openTopic(MODULES[4]);
  else if (event.key === '6') openTopic(MODULES[5]);
  else if (event.key === 'Escape' || event.key === 'Backspace') {
    if (stage.mapView?.zoomed) stage.mapView.zoomOut();
    else if (stage.info169View) stage.info169View.goBack();
    else if (stage.qrAppView) stage.qrAppView.goBack();
    else exitToIdle();
  } else if (event.key === 'ArrowRight' && stage.mapView) {
    stage.mapView.stepDistrict(1);
  } else if (event.key === 'ArrowLeft' && stage.mapView) {
    stage.mapView.stepDistrict(-1);
  } else if (event.key === 'ArrowRight' && stage.fortuneView) {
    stage.fortuneView.spin(1, 0.72);
  } else if (event.key === 'ArrowLeft' && stage.fortuneView) {
    stage.fortuneView.spin(-1, 0.72);
  } else if (event.key === 'ArrowRight' && stage.rxView) {
    stage.rxView.nudgeSplit(0.08);
  } else if (event.key === 'ArrowLeft' && stage.rxView) {
    stage.rxView.nudgeSplit(-0.08);
  } else if (event.key === 'ArrowRight' && stage.onlineView) {
    stage.onlineView.stepHorizontal(1);
  } else if (event.key === 'ArrowLeft' && stage.onlineView) {
    stage.onlineView.stepHorizontal(-1);
  } else if (event.key === 'ArrowUp' && stage.onlineView) {
    event.preventDefault();
    stage.onlineView.stepVertical(-1);
  } else if (event.key === 'ArrowDown' && stage.onlineView) {
    event.preventDefault();
    stage.onlineView.stepVertical(1);
  } else if (event.key === 'ArrowRight' && stage.info169View) {
    stage.info169View.stepScenario(1);
  } else if (event.key === 'ArrowLeft' && stage.info169View) {
    stage.info169View.stepScenario(-1);
  } else if ((event.key === 'Enter' || event.code === 'Space') && stage.info169View) {
    event.preventDefault();
    stage.info169View.triggerCall();
  } else if (event.key === 'ArrowRight' && stage.qrAppView) {
    stage.qrAppView.stepItem(1);
  } else if (event.key === 'ArrowLeft' && stage.qrAppView) {
    stage.qrAppView.stepItem(-1);
  } else if ((event.key === 'Enter' || event.code === 'Space') && stage.qrAppView) {
    event.preventDefault();
    stage.qrAppView.openSelected();
  } else if (event.code === 'Space' && stage.fortuneView) {
    event.preventDefault();
    stage.fortuneView.spin(1, 0.85);
  } else if (event.code === 'KeyR' && status.camera !== 'ready') {
    camera.start();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    gestures.reset();
    lastHandState = null;
    clearHoveredButton();
    stage.setHandCursor(null, null);
    resetCardFeedback(true);
    renderFeedback();
  }
});

window.addEventListener('pagehide', event => {
  if (!event.persisted) camera.close();
});

stage.setPoint(point);
stage.show(null);
setMode('idle');
camera.start();
