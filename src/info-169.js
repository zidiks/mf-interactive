// Interactive "Справочная аптек 169" module.
// Hybrid gesture control (Pose waves + ROI Hand Recognition):
//   - Horizontal waves (← / →): switch visitor inquiry scenario
//   - 👍 Thumb_Up hold (0.65s): dial 169 -> live 1.4s search across 235 pharmacies -> structured operator answer
//   - ✊ Closed_Fist hold (0.70s): return from answer back to scenario selection

const CALL_HOLD_MS = 650;
const BACK_HOLD_MS = 700;
const HOLD_GRACE_MS = 220;
const CALL_DURATION_MS = 2950;
const HOLD_RING_R = 16;
const HOLD_RING_CIRC = 2 * Math.PI * HOLD_RING_R;

const SCENARIOS = [
  {
    id: 'availability',
    tag: 'НАЛИЧИЕ И ЦЕНЫ',
    title: 'Поиск препарата и лучшей цены',
    query: '«Подскажите, где в Борисове есть Каптоприл 25 мг №40 и сколько он стоит?»',
    badge: 'Найдено в 4 аптеках района',
    headline: 'Лучшая цена: 1 р. 60 к.',
    summary: 'Оператор за 15 секунд сравнил остатки и цены по всей сети и подобрал ближайшую аптеку.',
    rows: [
      { left: 'Аптека №215 · пр-т Революции, 3', right: '1 р. 60 к.', highlight: true },
      { left: 'Аптека №167 · ул. 3-го Интернационала, 50', right: '1 р. 68 к.' },
      { left: 'Аптека №172 · ул. Чапаева, 50-1А', right: '1 р. 68 к.' },
    ],
    footer: 'Актуальные остатки и цены в реальном времени по 235 аптекам',
  },
  {
    id: 'booking',
    tag: 'БРОНИРОВАНИЕ',
    title: 'Бронь препарата до вечера',
    query: '«Отложите, пожалуйста, Супрадин №30, заберу сегодня после работы»',
    badge: 'Бронь оформлена · № 169-482',
    headline: 'Отложено до 20:00 без предоплаты',
    summary: 'Препарат зарезервирован в удобной аптеке. На кассе достаточно назвать номер брони.',
    rows: [
      { left: 'Препарат', right: 'Супрадин табл. №30' },
      { left: 'Аптека выдачи', right: 'ЦРА №16 · ул. Трусова, 43', highlight: true },
      { left: 'Срок хранения брони', right: 'Сегодня до 20:00' },
    ],
    footer: 'Гарантия наличия и фиксированной цены на момент бронирования',
  },
  {
    id: 'delivery',
    tag: 'ДОСТАВКА В АПТЕКУ',
    title: 'Доставка в удобную аптеку у дома',
    query: '«В моей аптеке нет нужного лекарства. Можно привезти его поближе?»',
    badge: 'Заявка принята в логистику',
    headline: 'Доставим в выбранную аптеку завтра к 12:00',
    summary: 'Оператор 169 оформляет перемещение редкого препарата со склада прямо в удобную вам аптеку.',
    rows: [
      { left: 'Маршрут', right: 'Склад МФ → Аптека №52' },
      { left: 'Готовность к выдаче', right: 'Завтра с 12:00', highlight: true },
      { left: 'Уведомление', right: 'Звонок оператора по прибытии' },
    ],
    footer: 'Бесплатное перемещение внутри сети РУП «Минская Фармация»',
  },
  {
    id: 'consult',
    tag: 'КОНСУЛЬТАЦИЯ',
    title: 'Режим работы и подбор аналога',
    query: '«До скольки сегодня работает дежурная аптека и есть ли аналог по рецепту?»',
    badge: 'Консультация провизора 169',
    headline: 'Подобрали синоним и ближайшую открытую аптеку',
    summary: 'Специалист справочной проверяет действующее вещество, дозировку и актуальный график работы.',
    rows: [
      { left: 'Действующее вещество', right: 'Проверено по реестру МЗ РБ' },
      { left: 'Ближайшая открытая', right: 'Аптека №321 · до 20:00', highlight: true },
      { left: 'Телефон аптеки', right: '8 (0177) 75-24-11' },
    ],
    footer: 'Единый короткий номер 169 для всех жителей Минской области',
  },
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export class Info169View {
  #root;
  #waveCanvas;
  #waveCtx;
  #badgeEl;
  #cardsWrap;
  #cardEls = [];
  #callingPanel;
  #dialDigitsEl;
  #dialKeyEls = new Map();
  #dialCallBtn;
  #dialStage = -1;
  #resultPanel;
  #holdHud;
  #holdFill;
  #holdIcon;
  #holdLabel;

  #selectedIdx = 0;
  #phase = 'select'; // 'select' | 'calling' | 'result'
  #callStartedAt = 0;
  #callTimer = null;

  // Hand hold FSM (mirrors OnlinePharmacyView)
  #holdType = null; // 'next' | 'back' | null
  #holdStartAt = null;
  #holdLastSeenAt = -Infinity;
  #holdProgress = 0;
  #holdLockedUntilRelease = false;
  #holdCooldownUntil = -Infinity;
  #waveSuppressUntil = -Infinity;
  #prevHandX = null;
  #prevHandY = null;
  #prevHandAt = -Infinity;

  #raf = null;
  #destroyed = false;

  constructor() {
    this.#root = this.#buildDOM();
    this.#syncView();
    this.#startWaveLoop();
  }

  get element() {
    return this.#root;
  }

  destroy() {
    this.#destroyed = true;
    clearTimeout(this.#callTimer);
    if (this.#raf !== null) {
      cancelAnimationFrame(this.#raf);
      this.#raf = null;
    }
  }

  canAcceptWave(now) {
    return this.#holdProgress < 0.36 && now >= this.#waveSuppressUntil;
  }

  stepScenario(delta) {
    if (this.#phase === 'calling') return;
    if (this.#phase === 'result') {
      this.#phase = 'select';
    }
    this.#selectedIdx = (this.#selectedIdx + (delta >= 0 ? 1 : -1) + SCENARIOS.length) % SCENARIOS.length;
    this.#syncView();
  }

  triggerCall() {
    if (this.#phase === 'calling') return;
    if (this.#phase === 'result') {
      // Advance to next scenario and call again for seamless demo flow
      this.#selectedIdx = (this.#selectedIdx + 1) % SCENARIOS.length;
    }
    this.#phase = 'calling';
    this.#callStartedAt = performance.now();
    this.#dialStage = -1;
    this.#resetDialer();
    this.#syncView();
    clearTimeout(this.#callTimer);
    this.#callTimer = setTimeout(() => {
      if (this.#destroyed) return;
      this.#phase = 'result';
      this.#syncView();
    }, CALL_DURATION_MS);
  }

  goBack() {
    clearTimeout(this.#callTimer);
    this.#phase = 'select';
    this.#syncView();
  }

  handleHandSample(hands, now) {
    const visible = (hands || []).filter(h => h.size >= 0.04);
    const hand = visible.length > 0
      ? visible.reduce((best, h) => (h.size > best.size ? h : best), visible[0])
      : null;

    if (!hand) {
      this.#prevHandX = null;
      this.#prevHandY = null;
      this.#prevHandAt = -Infinity;
      this.#holdLockedUntilRelease = false;
      if (now - this.#holdLastSeenAt > HOLD_GRACE_MS) {
        this.#holdType = null;
        this.#holdStartAt = null;
        this.#holdProgress = 0;
      }
      this.#syncHoldHud();
      return this.#gestureState(null, null);
    }

    let movingFast = false;
    if (this.#prevHandX !== null && now - this.#prevHandAt > 15 && now - this.#prevHandAt < 320) {
      const dt = (now - this.#prevHandAt) / 1000;
      const dist = Math.hypot(hand.x - this.#prevHandX, hand.y - this.#prevHandY);
      if (dist / dt > 0.65) movingFast = true;
    }
    this.#prevHandX = hand.x;
    this.#prevHandY = hand.y;
    this.#prevHandAt = now;

    if (movingFast) {
      this.#holdType = null;
      this.#holdStartAt = null;
      this.#holdProgress = 0;
      this.#syncHoldHud();
      return this.#gestureState(hand, null);
    }

    const isThumbUp = (hand.thumbUp ?? 0) >= 0.48;
    const isFist = !isThumbUp && (hand.fist ?? 0) >= 0.52 && (hand.open ?? 0) < 0.35;
    const activeHold = isThumbUp
      ? 'next'
      : (isFist && this.#phase !== 'select' ? 'back' : null);

    if (activeHold) {
      if (!this.#holdLockedUntilRelease && now >= this.#holdCooldownUntil) {
        if (this.#holdType !== activeHold) {
          this.#holdType = activeHold;
          this.#holdStartAt = now;
          this.#holdProgress = 0;
        }
        this.#holdLastSeenAt = now;
        const duration = activeHold === 'next' ? CALL_HOLD_MS : BACK_HOLD_MS;
        this.#holdProgress = Math.max(0, Math.min(1, (now - this.#holdStartAt) / duration));

        if (this.#holdProgress >= 0.36) {
          this.#waveSuppressUntil = Math.max(this.#waveSuppressUntil, now + 260);
        }

        if (this.#holdProgress >= 1) {
          const fired = activeHold;
          this.#holdType = null;
          this.#holdStartAt = null;
          this.#holdProgress = 0;
          this.#holdLockedUntilRelease = true;
          this.#holdCooldownUntil = now + 850;
          this.#waveSuppressUntil = now + 600;
          if (fired === 'next') this.triggerCall();
          else this.goBack();
          this.#syncHoldHud();
          return this.#gestureState(hand, fired);
        }
      }
      this.#syncHoldHud();
      return this.#gestureState(hand, null);
    }

    this.#holdLockedUntilRelease = false;
    if (now - this.#holdLastSeenAt > HOLD_GRACE_MS) {
      this.#holdType = null;
      this.#holdStartAt = null;
      this.#holdProgress = 0;
    }
    this.#syncHoldHud();
    return this.#gestureState(hand, null);
  }

  #gestureState(hand, fired) {
    return {
      handPresent: Boolean(hand),
      holdType: this.#holdType,
      holdProgress: this.#holdProgress,
      fired,
    };
  }

  #syncHoldHud() {
    if (!this.#holdHud) return;
    const active = Boolean(this.#holdType && this.#holdProgress > 0.02);
    this.#holdHud.dataset.active = String(active);
    this.#holdHud.dataset.type = this.#holdType || '';
    if (!active) {
      this.#holdFill.style.strokeDashoffset = String(HOLD_RING_CIRC);
      return;
    }
    this.#holdFill.style.strokeDashoffset = String(HOLD_RING_CIRC * (1 - this.#holdProgress));
    this.#holdIcon.textContent = this.#holdType === 'next' ? '📞' : '✊';
    this.#holdLabel.textContent = this.#holdType === 'next'
      ? (this.#phase === 'result' ? 'Следующий звонок 169' : 'Позвонить на 169')
      : 'Назад к запросам';
  }

  #buildDOM() {
    const wrap = el('div', 'scene info169-scene');

    // Floating 👍 / ✊ Hold Ring HUD (same clean pill as Online Pharmacy)
    this.#holdHud = el('div', 'op-hold-hud');
    this.#holdHud.dataset.active = 'false';
    this.#holdHud.innerHTML = `
      <div class="op-hold-ring">
        <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
          <circle class="op-hold-bg" cx="20" cy="20" r="${HOLD_RING_R}" />
          <circle class="op-hold-fill" cx="20" cy="20" r="${HOLD_RING_R}" />
        </svg>
        <span class="op-hold-icon">📞</span>
      </div>
      <span class="op-hold-label">Позвонить на 169</span>
    `;
    this.#holdFill = this.#holdHud.querySelector('.op-hold-fill');
    this.#holdIcon = this.#holdHud.querySelector('.op-hold-icon');
    this.#holdLabel = this.#holdHud.querySelector('.op-hold-label');
    this.#holdFill.style.strokeDasharray = String(HOLD_RING_CIRC);
    this.#holdFill.style.strokeDashoffset = String(HOLD_RING_CIRC);

    const layout = el('div', 'info169-layout');

    // TOP HEADER
    const header = el('div', 'info169-header');
    header.innerHTML = `
      <div class="info169-eyebrow mono">ЕДИНАЯ СПРАВОЧНАЯ СЛУЖБА</div>
      <h1 class="info169-title">Справочная аптек</h1>
    `;

    // CENTER STAGE: Horizontal typographic carousel (no cards) + calling/result states
    const stage = el('div', 'info169-stage');

    this.#cardsWrap = el('div', 'info169-carousel-wrap');
    const track = el('div', 'info169-carousel');
    this.#cardEls = SCENARIOS.map((sc, idx) => {
      const slide = el('div', 'info169-slide');
      slide.innerHTML = `
        <div class="info169-slide-tag mono">${sc.tag}</div>
        <div class="info169-slide-title">${sc.title}</div>
        <div class="info169-slide-query">${sc.query}</div>
      `;
      slide.addEventListener('click', () => {
        if (this.#selectedIdx === idx) {
          this.triggerCall();
        } else {
          this.#selectedIdx = idx;
          this.#syncView();
        }
      });
      track.append(slide);
      return slide;
    });

    this.#cardsWrap.append(track);

    this.#callingPanel = el('div', 'info169-calling-panel');
    this.#callingPanel.hidden = true;
    const keyDefs = [
      ['1', ''], ['2', 'ABC'], ['3', 'DEF'],
      ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'],
      ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'],
    ];
    const keysHtml = keyDefs.map(([digit, sub]) => `
      <div class="info169-key" data-digit="${digit}">
        <span class="info169-key-num">${digit}</span>
        ${sub ? `<span class="info169-key-sub">${sub}</span>` : ''}
      </div>
    `).join('');
    this.#callingPanel.innerHTML = `
      <div class="info169-dialer">
        <div class="info169-keypad-wrap">
          <div class="info169-keypad">${keysHtml}</div>
          <div class="info169-dial-call-btn" aria-hidden="true">
            <svg viewBox="4 4 28 28" width="24" height="24" fill="currentColor">
              <path d="M9.6 5.2c1.2-.8 2.8-.5 3.6.7l2.5 3.7c.7 1 .5 2.4-.4 3.2l-2 1.7c1.6 3.2 4.1 5.8 7.3 7.4l1.7-2c.8-.9 2.2-1.1 3.2-.4l3.7 2.5c1.2.8 1.5 2.4.7 3.6l-1.3 1.9c-1.3 1.9-3.7 2.7-6 2-8.2-2.6-14.7-9.1-17.3-17.3-.7-2.3.1-4.7 2-6l1.9-1.3z"/>
            </svg>
          </div>
        </div>
        <div class="info169-dial-info">
          <div class="info169-dial-screen">
            <span class="info169-dial-digits"></span>
            <span class="info169-dial-caret" aria-hidden="true"></span>
          </div>
        </div>
      </div>
    `;
    this.#dialDigitsEl = this.#callingPanel.querySelector('.info169-dial-digits');
    this.#dialCallBtn = this.#callingPanel.querySelector('.info169-dial-call-btn');
    this.#dialKeyEls.clear();
    this.#callingPanel.querySelectorAll('.info169-key').forEach(k => {
      this.#dialKeyEls.set(k.dataset.digit, k);
    });

    this.#resultPanel = el('div', 'info169-result-panel');
    this.#resultPanel.hidden = true;

    stage.append(this.#cardsWrap, this.#callingPanel, this.#resultPanel);

    // BOTTOM DOCK: Large 169 Call Card + Waveform + Large QR (matching card style)
    const dock = el('div', 'info169-dock');

    this.#badgeEl = el('div', 'info169-badge');
    this.#badgeEl.innerHTML = `
      <span class="info169-pulse-ring info169-pulse-1" aria-hidden="true"></span>
      <span class="info169-pulse-ring info169-pulse-2" aria-hidden="true"></span>
      <svg class="info169-phone-icon" viewBox="4 4 28 28" width="74" height="74" fill="currentColor" aria-hidden="true">
        <path d="M9.6 5.2c1.2-.8 2.8-.5 3.6.7l2.5 3.7c.7 1 .5 2.4-.4 3.2l-2 1.7c1.6 3.2 4.1 5.8 7.3 7.4l1.7-2c.8-.9 2.2-1.1 3.2-.4l3.7 2.5c1.2.8 1.5 2.4.7 3.6l-1.3 1.9c-1.3 1.9-3.7 2.7-6 2-8.2-2.6-14.7-9.1-17.3-17.3-.7-2.3.1-4.7 2-6l1.9-1.3z"/>
      </svg>
      <span class="info169-number">169</span>
    `;
    this.#badgeEl.addEventListener('click', () => this.triggerCall());

    const waveWrap = el('div', 'info169-wave-wrap');
    this.#waveCanvas = document.createElement('canvas');
    this.#waveCanvas.className = 'info169-wave-canvas';
    this.#waveCanvas.width = 440;
    this.#waveCanvas.height = 68;
    this.#waveCtx = this.#waveCanvas.getContext('2d');
    waveWrap.append(this.#waveCanvas);

    const qrBox = el('div', 'info169-qr-box');
    qrBox.innerHTML = `
      <div class="info169-qr-frame">
        <img src="./assets/art/qr-169.svg" alt="QR tel:169" width="136" height="136" />
      </div>
      <div class="info169-qr-title">Позвонить<br />с телефона</div>
    `;

    dock.append(this.#badgeEl, waveWrap, qrBox);
    layout.append(header, stage, dock);
    wrap.append(this.#holdHud, layout);

    return wrap;
  }

  #syncView() {
    const sc = SCENARIOS[this.#selectedIdx];
    const total = SCENARIOS.length;
    this.#root.dataset.phase = this.#phase;
    this.#badgeEl.dataset.calling = String(this.#phase === 'calling');
    this.#badgeEl.dataset.active = String(this.#phase === 'result');

    this.#cardEls.forEach((slide, i) => {
      let rel = (i - this.#selectedIdx + total) % total;
      if (rel > total / 2) rel -= total;
      slide.dataset.pos = String(rel);
      slide.dataset.active = String(rel === 0);
    });

    this.#cardsWrap.hidden = this.#phase !== 'select';
    this.#callingPanel.hidden = this.#phase !== 'calling';
    this.#resultPanel.hidden = this.#phase !== 'result';

    if (this.#phase === 'result') {
      const rowsHtml = sc.rows.map(r => `
        <div class="info169-res-row${r.highlight ? ' is-highlight' : ''}">
          <span>${r.left}</span>
          <strong>${r.right}</strong>
        </div>
      `).join('');
      this.#resultPanel.innerHTML = `
        <div class="info169-res-query">${sc.query}</div>
        <div class="info169-res-headline">${sc.headline}</div>
        <div class="info169-res-table">${rowsHtml}</div>
      `;
    }
  }

  #resetDialer() {
    this.#dialDigitsEl.innerHTML = '';
    this.#dialDigitsEl.parentElement.dataset.ringing = 'false';
    this.#dialKeyEls.forEach(k => {
      k.dataset.pressed = 'false';
      k.dataset.typed = 'false';
    });
    this.#dialCallBtn.dataset.pressed = 'false';
    this.#dialCallBtn.dataset.ringing = 'false';
  }

  #updateDialer(elapsed) {
    // Smooth press-and-release rhythm (~2.95s total):
    // 1: press '1' (240ms) -> 2: release (520ms)
    // 3: press '6' (760ms) -> 4: release (1040ms)
    // 5: press '9' (1280ms) -> 6: release (1560ms)
    // 7: press Call (1820ms) -> 8: ringing (2120ms..2950ms)
    const stage =
      elapsed >= 2120 ? 8 :
      elapsed >= 1820 ? 7 :
      elapsed >= 1560 ? 6 :
      elapsed >= 1280 ? 5 :
      elapsed >= 1040 ? 4 :
      elapsed >= 760 ? 3 :
      elapsed >= 520 ? 2 :
      elapsed >= 240 ? 1 : 0;

    if (stage === this.#dialStage) return;
    this.#dialStage = stage;

    const releaseKeys = () => {
      this.#dialKeyEls.forEach(k => { k.dataset.pressed = 'false'; });
    };

    const pressKey = digit => {
      releaseKeys();
      const keyEl = this.#dialKeyEls.get(digit);
      if (keyEl) {
        keyEl.dataset.pressed = 'true';
        keyEl.dataset.typed = 'true';
      }
      const span = el('span', 'info169-dial-char', digit);
      this.#dialDigitsEl.append(span);
    };

    if (stage === 1) pressKey('1');
    else if (stage === 2) releaseKeys();
    else if (stage === 3) pressKey('6');
    else if (stage === 4) releaseKeys();
    else if (stage === 5) pressKey('9');
    else if (stage === 6) releaseKeys();
    else if (stage === 7) {
      releaseKeys();
      this.#dialCallBtn.dataset.pressed = 'true';
    } else if (stage === 8) {
      this.#dialCallBtn.dataset.pressed = 'false';
      this.#dialCallBtn.dataset.ringing = 'true';
      this.#dialDigitsEl.parentElement.dataset.ringing = 'true';
    }
  }

  #startWaveLoop() {
    const draw = now => {
      if (this.#destroyed) return;
      this.#raf = requestAnimationFrame(draw);

      if (this.#phase === 'calling') {
        this.#updateDialer(now - this.#callStartedAt);
      }

      const ctx = this.#waveCtx;
      const w = this.#waveCanvas.width;
      const h = this.#waveCanvas.height;
      ctx.clearRect(0, 0, w, h);

      const t = now * 0.001;
      const energy = this.#phase === 'calling' ? 1.0 : this.#phase === 'result' ? 0.55 : 0.22;
      const bars = 38;
      const gap = 4;
      const barW = (w - gap * (bars - 1)) / bars;

      for (let i = 0; i < bars; i++) {
        const norm = i / (bars - 1);
        const envelope = Math.sin(norm * Math.PI);
        const wave =
          Math.sin(t * (this.#phase === 'calling' ? 8.5 : 3.2) + i * 0.45) * 0.5 +
          Math.cos(t * 4.7 - i * 0.28) * 0.5;
        const amp = (0.14 + Math.abs(wave) * 0.86 * energy) * envelope;
        const bh = Math.max(5, amp * (h - 10));
        const x = i * (barW + gap);
        const y = (h - bh) * 0.5;
        ctx.fillStyle = this.#phase === 'calling'
          ? `rgba(11, 132, 200, ${(0.45 + amp * 0.55).toFixed(2)})`
          : `rgba(0, 90, 161, ${(0.22 + amp * 0.52).toFixed(2)})`;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, bh, barW * 0.5);
        ctx.fill();
      }
    };
    this.#raf = requestAnimationFrame(draw);
  }
}
