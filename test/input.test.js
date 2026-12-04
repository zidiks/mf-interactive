import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PoseWaveTracker } from '../src/camera.js';
import { OneEuroFilter } from '../src/filters.js';
import { GestureEngine, SwipeTracker, summarizeHands } from '../src/gestures.js';
import { CardReader, moduleForCode } from '../src/modules.js';
import { qrPose } from '../src/feedback.js';
import { cameraOrigin, restorePoint } from '../src/stage.js';
import { PHARMACY_DATA } from '../src/data/pharmacies.js';

const palm = { x: 0.47, y: 0.52, size: 0.16, open: 0.92 };

function arm(tracker, time = 0) {
  for (let elapsed = 0; elapsed <= 500; elapsed += 100) {
    assert.equal(tracker.update([palm], time + elapsed), null);
  }
  assert.equal(tracker.armed, true);
}

test('a clear QR opens a known module once and re-arms when the card is removed', () => {
  const reader = new CardReader();
  assert.equal(reader.read('https://example.test', 0), null);
  assert.equal(reader.read('MF:1:ONLINE', 100), null);
  assert.equal(reader.read('MF:1:ONLINE', 350), null);
  assert.equal(reader.progress, 0.5);
  assert.equal(reader.read('MF:1:ONLINE', 600)?.id, 'online');
  assert.equal(reader.progress, 1);
  assert.equal(reader.read('MF:1:ONLINE', 750), null);
  assert.equal(reader.read(null, 1270), null);
  assert.equal(reader.progress, 0);
  assert.equal(reader.read('MF:1:ONLINE', 1400), null);
  assert.equal(reader.read('MF:1:ONLINE', 1650), null);
  assert.equal(reader.read('MF:1:ONLINE', 1900)?.id, 'online');
  assert.equal(reader.read('MF:1:REGIONS', 2050), null);
  assert.equal(reader.read('MF:1:REGIONS', 2350), null);
  assert.equal(reader.read('MF:1:REGIONS', 2550)?.id, 'regions');
  assert.equal(moduleForCode('MF:1:RX')?.id, 'rx');
  assert.equal(moduleForCode('MF:1:FORTUNE')?.id, 'fortune');
  assert.equal(Boolean(moduleForCode('MF:1:FORTUNE')?.superFirst), false);
  assert.equal(moduleForCode('MF:1:FORTUNE:SUPER')?.id, 'fortune');
  assert.equal(moduleForCode('MF:1:FORTUNE:SUPER')?.superFirst, true);
  assert.equal(moduleForCode('MF:1:INFO169')?.id, 'info169');
  assert.equal(moduleForCode('MF:1:QRAPP')?.id, 'qrapp');
  assert.equal(moduleForCode('MF:1:LOGISTICS'), undefined);
});

test('removing a card before confirmation resets the QR hold', () => {
  const reader = new CardReader();
  reader.read('MF:1:RX', 0);
  reader.read('MF:1:RX', 350);
  assert.equal(reader.progress, 0.7);
  reader.read(null, 450);
  assert.equal(reader.read('MF:1:RX', 560), null);
  assert.equal(reader.progress, 0);
  assert.equal(reader.read('MF:1:RX', 900), null);
  assert.equal(reader.read('MF:1:RX', 1060)?.id, 'rx');
});

test('the card preview follows the mirrored QR position', () => {
  const pose = qrPose({
    topLeftCorner: { x: 350, y: 180 }, topRightCorner: { x: 450, y: 180 },
    bottomRightCorner: { x: 450, y: 280 }, bottomLeftCorner: { x: 350, y: 280 },
  }, 640, 480);
  assert.ok(pose.x < 0 && pose.y < 0);
  assert.equal(Math.abs(pose.tilt), 0);
  assert.ok(pose.scale > 0.88 && pose.scale < 1.13);
});

test('camera calibration migrates old positions to the nearest screen edge', () => {
  assert.deepEqual(restorePoint({ x: 0.51, y: 0.1 }), { edge: 'top', offset: 0.51 });
  assert.deepEqual(restorePoint({ x: 0.94, y: 0.66 }), { edge: 'right', offset: 0.66 });
  assert.deepEqual(restorePoint({ edge: 'left', offset: -0.2 }), { edge: 'left', offset: 0.06 });
});

test('the wave starts beyond the physical viewport even when the stage has margins', () => {
  assert.deepEqual(cameraOrigin({ edge: 'top', offset: 0.5 }, 1440, 900), { x: 720, y: -28 });
  const left = cameraOrigin({ edge: 'left', offset: 0.5 }, 1920, 900);
  assert.deepEqual(left, { x: -268, y: 450 });
  const bottom = cameraOrigin({ edge: 'bottom', offset: 0.5 }, 1440, 1080);
  assert.deepEqual(bottom, { x: 720, y: 1018 });
});

test('a palm must hold before a swipe and a return movement cannot trigger a second command', () => {
  const tracker = new SwipeTracker();
  tracker.update([palm], 0);
  tracker.update([palm], 200);
  assert.equal(tracker.progress, 0.4);
  assert.equal(tracker.preview, palm);
  tracker.reset();
  const sideways = { ...palm, x: palm.x - 0.22 };
  assert.equal(tracker.update([sideways], 0), null);
  assert.equal(tracker.update([palm], 130), null);
  arm(tracker, 200);
  assert.equal(tracker.update([sideways], 800), 'left');
  assert.equal(tracker.armed, false);
  assert.equal(tracker.preview, null);
  assert.equal(tracker.update([palm], 900), null);
  assert.equal(tracker.update([sideways], 1000), null);
  tracker.update([], 1100);
  tracker.update([], 1350);
  arm(tracker, 1450);
  assert.equal(tracker.update([{ ...palm, x: palm.x + 0.20 }], 2050), 'right');
});

test('a nearby second palm or missing tracked hand cancels the command', () => {
  const tracker = new SwipeTracker();
  arm(tracker);
  assert.equal(tracker.update([palm, { ...palm, x: 0.8 }], 600), null);
  assert.equal(tracker.armed, false);
  assert.equal(tracker.update([{ ...palm, y: 0.28 }], 700), null);
  arm(tracker, 800);
  assert.equal(tracker.update([], 1400), null);
  assert.equal(tracker.armed, false);
  assert.equal(tracker.update([{ ...palm, y: 0.28 }], 1500), null);
});

test('a distant bystander hand is filtered, and diagonal motion is not a swipe', () => {
  const tracker = new SwipeTracker();
  const small = { ...palm, x: 0.8, size: 0.04 };
  for (let time = 0; time <= 500; time += 100) tracker.update([palm, small], time);
  assert.equal(tracker.armed, true);
  assert.equal(tracker.update([{ ...palm, x: 0.61, y: 0.38 }, small], 600), null);
  assert.equal(tracker.update([{ ...palm, y: 0.31 }, small], 700), 'up');
});

test('camera hand data is mirrored to the visitor view and retains the open palm score', () => {
  const points = Array.from({ length: 21 }, () => ({ x: 0.25, y: 0.5 }));
  points[5] = { x: 0.17, y: 0.50 };
  points[17] = { x: 0.33, y: 0.50 };
  const result = {
    landmarks: [points],
    gestures: [[{ categoryName: 'Open_Palm', score: 0.89 }]],
  };
  const [hand] = summarizeHands(result);
  assert.equal(hand.x, 0.75);
  assert.ok(Math.abs(hand.size - 0.16) < 1e-6);
  assert.equal(hand.open, 0.89);
});

test('a borderline palm score requires extended fingers', () => {
  const points = Array.from({ length: 21 }, () => ({ x: 0.4, y: 0.6 }));
  const fingers = [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]];
  const result = { landmarks: [points], gestures: [[{ categoryName: 'Open_Palm', score: 0.58 }]] };
  assert.equal(summarizeHands(result)[0].open, 0);
  for (const [i, [base, joint, tip]] of fingers.entries()) {
    const x = 0.38 + i * 0.03;
    points[base] = { x, y: 0.50 };
    points[joint] = { x, y: 0.42 };
    points[tip] = { x, y: 0.34 };
  }
  assert.equal(summarizeHands(result)[0].open, 0.58);
});

test('GestureEngine fires fast velocity swipe without dead hold and blocks return swing', () => {
  const engine = new GestureEngine({ width: 1440, height: 900 });
  const base = { x: 0.62, y: 0.5, aimX: 0.62, aimY: 0.5, size: 0.16, open: 0.9, fist: 0, pinch: 0.9 };
  assert.equal(engine.update([base], 0).command, null);
  assert.equal(engine.update([{ ...base, x: 0.54, aimX: 0.54 }], 60).command, null);
  assert.equal(engine.update([{ ...base, x: 0.41, aimX: 0.41 }], 130).command, 'left');
  // Immediate return movement must not double-trigger
  assert.equal(engine.update([{ ...base, x: 0.62, aimX: 0.62 }], 260).command, null);
});

test('GestureEngine detects pinch select and fist hold back', () => {
  const engine = new GestureEngine({ width: 1440, height: 900 });
  const base = { x: 0.5, y: 0.5, aimX: 0.5, aimY: 0.5, size: 0.16, open: 0.9, fist: 0, pinch: 0.9 };
  engine.update([base], 0);
  // Pinch engage + hold 80ms -> select
  assert.equal(engine.update([{ ...base, pinch: 0.25 }], 100).command, null);
  assert.equal(engine.update([{ ...base, pinch: 0.24 }], 190).command, 'select');
  // Release pinch
  assert.equal(engine.update([{ ...base, pinch: 0.8 }], 280).command, null);
  // Fist hold for 360ms -> back
  const fist = { ...base, open: 0, fist: 0.9, pinch: 0.8 };
  assert.equal(engine.update([fist], 400).command, null);
  const mid = engine.update([fist], 580);
  assert.equal(mid.command, null);
  assert.ok(mid.backProgress > 0.4 && mid.backProgress < 0.6);
  assert.equal(engine.update([fist], 770).command, 'back');
});

test('pharmacy snapshot contains all 235 active pharmacies without schedules', () => {
  assert.equal(PHARMACY_DATA.stats.total, 235);
  assert.equal(PHARMACY_DATA.stats.districts, 23);
  assert.ok(PHARMACY_DATA.stats.production >= 18);
  for (const p of PHARMACY_DATA.pharmacies) {
    assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lon));
    assert.equal('schedules' in p, false);
    assert.equal('special_schedules' in p, false);
  }
});

function makePose({ shCx = 0.5, shCy = 0.55, span = 0.25, wx = 0.5, wy = 0.50, wv = 0.9 } = {}) {
  return [{
    shoulderSpan: span,
    leftShoulder: { x: shCx - span * 0.5, y: shCy, v: 0.95 },
    rightShoulder: { x: shCx + span * 0.5, y: shCy, v: 0.95 },
    leftWrist: null,
    rightWrist: { x: wx, y: wy, v: wv },
    leftIndex: null,
    rightIndex: null,
  }];
}

test('OneEuroFilter dampens stationary jitter while tracking fast ramps tightly', () => {
  const f = new OneEuroFilter({ minCutoff: 1.2, beta: 4.5 });
  const a = f.filter(0.50, 0.033);
  const b = f.filter(0.52, 0.033);
  // Small jitter is heavily smoothed
  assert.ok(b - a < 0.01);
  // Fast deliberate ramp catches up quickly
  let v = b;
  for (let i = 1; i <= 5; i++) v = f.filter(0.52 + i * 0.08, 0.033);
  assert.ok(v > 0.84);
});

test('PoseWaveTracker spin profile rejects low waist motion and walking passersby, fires on deliberate raised wave', () => {
  const tracker = new PoseWaveTracker();
  // Warm up presence (>= 280ms)
  for (let t = 0; t <= 320; t += 40) {
    assert.equal(tracker.update(makePose({ wx: 0.38, wy: 0.78 }), t, { profile: 'spin' }).command, null);
  }
  // 1. Fast movement down at waist height (wy = 0.78 -> relY = +0.92 > 0.32) must be rejected
  for (let i = 1; i <= 4; i++) {
    const r = tracker.update(makePose({ wx: 0.38 + i * 0.08, wy: 0.78 }), 320 + i * 35, { profile: 'spin' });
    assert.equal(r.command, null);
  }
  // 2. Walking passerby shifting torso rapidly while swinging raised arm must be rejected
  const walkTracker = new PoseWaveTracker();
  for (let t = 0; t <= 320; t += 40) {
    walkTracker.update(makePose({ shCx: 0.25, wx: 0.20, wy: 0.52 }), t, { profile: 'spin' });
  }
  for (let i = 1; i <= 5; i++) {
    const r = walkTracker.update(
      makePose({ shCx: 0.25 + i * 0.04, wx: 0.20 + i * 0.09, wy: 0.52 }),
      320 + i * 35,
      { profile: 'spin' }
    );
    assert.equal(r.command, null);
  }
  // 3. Deliberate raised horizontal sweep at chest height fires cleanly
  let fired = null;
  for (let t = 600; t <= 720; t += 40) {
    tracker.update(makePose({ wx: 0.34, wy: 0.52 }), t, { profile: 'spin' });
  }
  for (let i = 1; i <= 5; i++) {
    const r = tracker.update(makePose({ wx: 0.34 + i * 0.075, wy: 0.52 }), 720 + i * 35, { profile: 'spin' });
    if (r.command) fired = r.command;
  }
  assert.equal(fired, 'right');
});

test('PoseWaveTracker geometric return guard blocks return swing and re-arms after brief pause', () => {
  const tracker = new PoseWaveTracker();
  for (let t = 0; t <= 160; t += 40) {
    tracker.update(makePose({ wx: 0.36, wy: 0.52 }), t, { profile: 'scroll' });
  }
  // Wave right (0.36 -> 0.60)
  let first = null;
  for (let i = 1; i <= 4; i++) {
    const r = tracker.update(makePose({ wx: 0.36 + i * 0.06, wy: 0.52 }), 160 + i * 35, { profile: 'scroll' });
    if (r.command) first = r.command;
  }
  assert.equal(first, 'right');

  // Immediate return swing back toward startX (0.60 -> 0.36) must be suppressed
  for (let i = 1; i <= 4; i++) {
    const r = tracker.update(makePose({ wx: 0.60 - i * 0.06, wy: 0.52 }), 340 + i * 35, { profile: 'scroll' });
    assert.equal(r.command, null);
  }

  // Separate check: pausing briefly (320ms) at peak position re-arms opposite wave cleanly (no 2.4s dead lockout!)
  const rearmTracker = new PoseWaveTracker();
  for (let t = 0; t <= 160; t += 40) {
    rearmTracker.update(makePose({ wx: 0.36, wy: 0.52 }), t, { profile: 'scroll' });
  }
  let rightFired = null;
  for (let i = 1; i <= 4; i++) {
    const r = rearmTracker.update(makePose({ wx: 0.36 + i * 0.06, wy: 0.52 }), 160 + i * 35, { profile: 'scroll' });
    if (r.command) rightFired = r.command;
  }
  assert.equal(rightFired, 'right');

  // Hold still at 0.60 for ~360ms -> return guard clears
  for (let t = 340; t <= 700; t += 40) {
    assert.equal(rearmTracker.update(makePose({ wx: 0.60, wy: 0.52 }), t, { profile: 'scroll' }).command, null);
  }
  let reverse = null;
  for (let i = 1; i <= 4; i++) {
    const r = rearmTracker.update(makePose({ wx: 0.60 - i * 0.065, wy: 0.52 }), 700 + i * 35, { profile: 'scroll' });
    if (r.command) reverse = r.command;
  }
  assert.equal(reverse, 'left');
});

test('PoseWaveTracker adapts to low FPS (~7fps / 155ms) and greater stand distance for both scroll and spin', () => {
  // 1. Scroll profile (Pharmacy Map) at ~6.5fps (155ms/frame) and smaller shoulder span (0.18)
  const scrollTracker = new PoseWaveTracker();
  for (let i = 0; i < 3; i++) {
    assert.equal(
      scrollTracker.update(makePose({ shCy: 0.55, span: 0.18, wx: 0.42, wy: 0.63 }), i * 155, { profile: 'scroll' }).command,
      null
    );
  }
  let scrollCmd = null;
  const scrollWave = [0.48, 0.55];
  for (let i = 0; i < scrollWave.length; i++) {
    const r = scrollTracker.update(
      makePose({ shCy: 0.55, span: 0.18, wx: scrollWave[i], wy: 0.63 }),
      465 + i * 155,
      { profile: 'scroll' }
    );
    if (r.command) scrollCmd = r.command;
  }
  assert.equal(scrollCmd, 'right');

  // 2. Spin profile (Fortune Wheel) at ~6.5fps (155ms/frame) and greater distance (span 0.16, chest height relY ~0.44)
  const spinTracker = new PoseWaveTracker();
  for (let i = 0; i < 3; i++) {
    assert.equal(
      spinTracker.update(makePose({ shCy: 0.55, span: 0.16, wx: 0.42, wy: 0.62 }), i * 155, { profile: 'spin' }).command,
      null
    );
  }
  let spinCmd = null;
  const spinWave = [0.49, 0.56];
  for (let i = 0; i < spinWave.length; i++) {
    const r = spinTracker.update(
      makePose({ shCy: 0.55, span: 0.16, wx: spinWave[i], wy: 0.62 }),
      465 + i * 155,
      { profile: 'spin' }
    );
    if (r.command) spinCmd = r.command;
  }
  assert.equal(spinCmd, 'right');

  // Immediate return swing at low FPS must still be blocked
  const ret = spinTracker.update(
    makePose({ shCy: 0.55, span: 0.16, wx: 0.43, wy: 0.62 }),
    465 + 2 * 155,
    { profile: 'spin' }
  );
  assert.equal(ret.command, null);
});
