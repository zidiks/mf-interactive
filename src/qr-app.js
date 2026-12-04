// Interactive "Инфокиоск по QR в аптеке (minfarm.by/app)" module.
// Hybrid gesture control (Pose waves + ROI Hand Recognition):
//   - View 'search':
//       * Horizontal waves (← / →): select popular medicine query (live search highlight)
//       * 👍 Thumb_Up hold (0.65s): open real-time availability & prices across nearby pharmacies
//   - View 'detail' (3 app tabs: Наличие | Все аптеки | Все лекарства):
//       * Horizontal waves (← / →): switch between app tabs
//       * ✊ Closed_Fist hold (0.70s): return to Search screen

const OPEN_HOLD_MS = 650;
const BACK_HOLD_MS = 700;
const HOLD_GRACE_MS = 220;
const HOLD_RING_R = 16;
const HOLD_RING_CIRC = 2 * Math.PI * HOLD_RING_R;

const DRUGS = [
  {
    id: 'captopril',
    query: 'каптоприл',
    name: 'Каптоприл таблетки 25мг упаковка №40',
    maker: 'Борисовский завод медпрепаратов, Беларусь',
    priceFrom: 'от 1р. 60к.',
    offers: [
      { pharmacy: 'Аптека №215 г. Борисов', addr: 'г. Борисов, пр-т Революции, 3', phone: '8(0177) 78-86-44', price: '1р. 60к.', best: true },
      { pharmacy: 'Аптека №167 г. Борисов', addr: 'г. Борисов, ул. 3-го Интернационала, 50', phone: '8(0177) 74-89-83', price: '1р. 68к.' },
      { pharmacy: 'Аптека №172 г. Борисов', addr: 'г. Борисов, ул. Чапаева, 50-1А', phone: '8(0177) 73-22-71', price: '1р. 68к.' },
      { pharmacy: 'ЦРА №16 Борисовского района', addr: 'г. Борисов, ул. Трусова, 43', phone: '8(0177) 75-10-04', price: '1р. 72к.' },
    ],
  },
  {
    id: 'losartan',
    query: 'лозартан',
    name: 'Лозартан-АМ таблетки п/о 50мг №30',
    maker: 'АмантисМед, Беларусь',
    priceFrom: 'от 5р. 39к.',
    offers: [
      { pharmacy: 'ЦРА №16 Борисовского района', addr: 'г. Борисов, ул. Трусова, 43', phone: '8(0177) 75-10-04', price: '5р. 39к.', best: true },
      { pharmacy: 'Аптека №52 г. Борисов', addr: 'г. Борисов, ул. Чапаева, 18-19', phone: '8(0177) 72-32-01', price: '5р. 45к.' },
      { pharmacy: 'Аптека №321 г. Борисов', addr: 'г. Борисов, ул. Серебренникова, 20В', phone: '8(0177) 75-24-11', price: '5р. 52к.' },
    ],
  },
  {
    id: 'ascorbic',
    query: 'аскорбиновая',
    name: 'Аскорбиновая кислота БАД с глюкозой 3г №10',
    maker: 'БиоЗдраВит, Беларусь',
    priceFrom: 'от 0р. 71к.',
    offers: [
      { pharmacy: 'Аптека №52 г. Борисов', addr: 'г. Борисов, ул. Чапаева, 18-19', phone: '8(0177) 72-32-01', price: '0р. 71к.', best: true },
      { pharmacy: 'Аптека №215 г. Борисов', addr: 'г. Борисов, пр-т Революции, 3', phone: '8(0177) 78-86-44', price: '0р. 74к.' },
      { pharmacy: 'Аптека №321 г. Борисов', addr: 'г. Борисов, ул. Серебренникова, 20В', phone: '8(0177) 75-24-11', price: '0р. 75к.' },
    ],
  },
  {
    id: 'cream',
    query: 'крем детский',
    name: 'Невская Косметика Крем детский лёгкий 40мл',
    maker: 'ОАО Невская Косметика, РФ',
    priceFrom: 'от 4р. 51к.',
    offers: [
      { pharmacy: 'Аптека №321 г. Борисов', addr: 'г. Борисов, ул. Серебренникова, 20В', phone: '8(0177) 75-24-11', price: '4р. 51к.', best: true },
      { pharmacy: 'ЦРА №16 Борисовского района', addr: 'г. Борисов, ул. Трусова, 43', phone: '8(0177) 75-10-04', price: '4р. 60к.' },
      { pharmacy: 'Аптека №167 г. Борисов', addr: 'г. Борисов, ул. 3-го Интернационала, 50', phone: '8(0177) 74-89-83', price: '4р. 65к.' },
    ],
  },
];

const DISTRICT_PHARMACIES = [
  { name: 'ЦРА №16 Борисовского района', addr: 'г. Борисов, ул. Трусова, 43', phone: '8(0177) 75-10-04', hours: 'Будни: 08:00–20:00 · Сб: 09:00–17:30 · Перерыв 13:00–13:30' },
  { name: 'Аптека №52 г. Борисов', addr: 'г. Борисов, ул. Чапаева, 18-19', phone: '8(0177) 72-32-01', hours: 'Будни: 09:00–17:30 · Перерыв 13:00–13:30' },
  { name: 'Аптека №321 г. Борисов', addr: 'г. Борисов, ул. Серебренникова, 20В', phone: '8(0177) 75-24-11', hours: 'Будни: 09:00–20:00 · Сб: 10:00–18:30 · Перерыв 14:00–14:30' },
  { name: 'Аптека №215 г. Борисов', addr: 'г. Борисов, пр-т Революции, 3', phone: '8(0177) 78-86-44', hours: 'Будни: 08:00–20:00 · Сб–Вс: 09:00–17:00' },
];

const ALL_ITEMS = [
  { name: 'Лозартан-АМ таблетки п/о 50мг №30', maker: 'АмантисМед, Беларусь', price: 'от 5р. 39к.' },
  { name: 'Невская Косметика Крем детский 40мл', maker: 'ОАО Невская Косметика', price: 'от 4р. 51к.' },
  { name: 'Аскорбиновая кислота БАД 3г №10', maker: 'БиоЗдраВит, Беларусь', price: 'от 0р. 71к.' },
  { name: 'Каптоприл таблетки 25мг №40', maker: 'Борисовский завод медпрепаратов', price: 'от 1р. 60к.' },
  { name: 'Витэкс Живой шёлк Шампунь-шёлк', maker: 'Витэкс, Беларусь', price: 'от 5р. 86к.' },
];

const DETAIL_TABS = [
  { id: 'offers', label: 'Наличие' },
  { id: 'pharmacies', label: 'Все аптеки' },
  { id: 'catalog', label: 'Все лекарства' },
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export class QrAppView {
  #root;
  #phoneHeaderTitle;
  #phoneSearchText;
  #phoneBody;
  #phoneTabsEl;
  #tabBtns = [];
  #stepHintEl;
  #holdHud;
  #holdFill;
  #holdIcon;
  #holdLabel;

  #mode = 'search'; // 'search' | 'detail'
  #drugIdx = 0;
  #tabIdx = 0;

  // Hand hold FSM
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

  constructor() {
    this.#root = this.#buildDOM();
    this.#syncView();
  }

  get element() {
    return this.#root;
  }

  destroy() {
    // Nothing async to clean up
  }

  canAcceptWave(now) {
    return this.#holdProgress < 0.36 && now >= this.#waveSuppressUntil;
  }

  stepItem(delta) {
    const dir = delta >= 0 ? 1 : -1;
    if (this.#mode === 'search') {
      this.#drugIdx = (this.#drugIdx + dir + DRUGS.length) % DRUGS.length;
    } else {
      this.#tabIdx = (this.#tabIdx + dir + DETAIL_TABS.length) % DETAIL_TABS.length;
    }
    this.#syncView();
  }

  openSelected() {
    if (this.#mode === 'search') {
      this.#mode = 'detail';
      this.#tabIdx = 0;
      this.#syncView();
    } else {
      // On detail view, 👍 cycles to next tab for fluid one-gesture browsing
      this.#tabIdx = (this.#tabIdx + 1) % DETAIL_TABS.length;
      this.#syncView();
    }
  }

  goBack() {
    if (this.#mode !== 'search') {
      this.#mode = 'search';
      this.#syncView();
    }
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
      : (isFist && this.#mode === 'detail' ? 'back' : null);

    if (activeHold) {
      if (!this.#holdLockedUntilRelease && now >= this.#holdCooldownUntil) {
        if (this.#holdType !== activeHold) {
          this.#holdType = activeHold;
          this.#holdStartAt = now;
          this.#holdProgress = 0;
        }
        this.#holdLastSeenAt = now;
        const duration = activeHold === 'next' ? OPEN_HOLD_MS : BACK_HOLD_MS;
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
          if (fired === 'next') this.openSelected();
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
    this.#holdIcon.textContent = this.#holdType === 'next' ? '👍' : '✊';
    this.#holdLabel.textContent = this.#holdType === 'next'
      ? (this.#mode === 'search' ? 'Показать наличие в аптеках' : 'Следующая вкладка')
      : 'Назад к поиску';
  }

  #buildDOM() {
    const wrap = el('div', 'scene qrapp-scene');

    // Floating 👍 / ✊ Hold Ring HUD
    this.#holdHud = el('div', 'op-hold-hud');
    this.#holdHud.dataset.active = 'false';
    this.#holdHud.innerHTML = `
      <div class="op-hold-ring">
        <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
          <circle class="op-hold-bg" cx="20" cy="20" r="${HOLD_RING_R}" />
          <circle class="op-hold-fill" cx="20" cy="20" r="${HOLD_RING_R}" />
        </svg>
        <span class="op-hold-icon">👍</span>
      </div>
      <span class="op-hold-label">Показать наличие</span>
    `;
    this.#holdFill = this.#holdHud.querySelector('.op-hold-fill');
    this.#holdIcon = this.#holdHud.querySelector('.op-hold-icon');
    this.#holdLabel = this.#holdHud.querySelector('.op-hold-label');
    this.#holdFill.style.strokeDasharray = String(HOLD_RING_CIRC);
    this.#holdFill.style.strokeDashoffset = String(HOLD_RING_CIRC);

    const grid = el('div', 'qrapp-grid');

    // LEFT COLUMN: Story + Benefits + Real Scannable QR to minfarm.by/app
    const left = el('div', 'qrapp-left');
    left.innerHTML = `
      <div class="qrapp-eyebrow mono">ВМЕСТО СЕНСОРНЫХ СТОЕК · QR В ЗАЛЕ АПТЕКИ</div>
      <h1 class="qrapp-title">Инфокиоск в&nbsp;вашем телефоне</h1>
      <p class="qrapp-lead">В аптеках размещены QR-коды — наведите камеру смартфона и&nbsp;смотрите актуальные цены и&nbsp;наличие в&nbsp;этой и&nbsp;ближайших аптеках района.</p>
      <ul class="qrapp-list">
        <li><span class="qrapp-bullet"></span>Без очередей к терминалу — сервис открывается прямо в браузере</li>
        <li><span class="qrapp-bullet"></span>Мгновенное сравнение цен по всем аптекам выбранного района</li>
        <li><span class="qrapp-bullet"></span>Адреса, телефоны и актуальный режим работы каждой аптеки</li>
      </ul>
      <div class="qrapp-qr-card">
        <div class="qrapp-qr-frame">
          <img src="./assets/art/qr-minfarm-app.svg" alt="QR minfarm.by/app" width="102" height="102" />
        </div>
        <div class="qrapp-qr-copy">
          <div class="qrapp-qr-domain">minfarm.by/app</div>
          <div class="qrapp-qr-sub">Отсканируйте прямо сейчас с телефона — откроется реальный сервис поиска по аптекам</div>
        </div>
      </div>
    `;
    this.#stepHintEl = el('div', 'qrapp-gesture-pill mono');
    left.append(this.#stepHintEl);

    // RIGHT COLUMN: Live Interactive Smartphone Mockup (authentic minfarm.by/app UI)
    const right = el('div', 'qrapp-right');
    const phone = el('div', 'qrapp-phone');
    phone.innerHTML = `
      <div class="qrapp-phone-notch" aria-hidden="true"></div>
      <div class="qrapp-app-header">
        <div class="qrapp-app-topbar">
          <span class="qrapp-app-back">‹ Назад</span>
          <span class="qrapp-app-region">Борисовский район</span>
        </div>
        <div class="qrapp-app-searchbar">
          <span class="qrapp-app-search-text"></span>
          <span class="qrapp-app-search-btn" aria-hidden="true">
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none">
              <circle cx="9" cy="9" r="5.5" stroke="currentColor" stroke-width="2"/>
              <path d="M13.5 13.5L17 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </span>
        </div>
      </div>
    `;
    this.#phoneHeaderTitle = phone.querySelector('.qrapp-app-back');
    this.#phoneSearchText = phone.querySelector('.qrapp-app-search-text');
    this.#phoneHeaderTitle.addEventListener('click', () => this.goBack());

    this.#phoneBody = el('div', 'qrapp-app-body');

    this.#phoneTabsEl = el('div', 'qrapp-app-tabs');
    this.#tabBtns = DETAIL_TABS.map((tab, idx) => {
      const btn = el('button', 'qrapp-app-tab', tab.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.#mode = 'detail';
        this.#tabIdx = idx;
        this.#syncView();
      });
      this.#phoneTabsEl.append(btn);
      return btn;
    });

    phone.append(this.#phoneBody, this.#phoneTabsEl);
    right.append(phone);

    grid.append(left, right);
    wrap.append(this.#holdHud, grid);
    return wrap;
  }

  #syncView() {
    const drug = DRUGS[this.#drugIdx];
    this.#root.dataset.mode = this.#mode;
    this.#phoneSearchText.innerHTML = `${drug.query}<span class="qrapp-cursor"></span>`;
    this.#phoneHeaderTitle.style.opacity = this.#mode === 'detail' ? '1' : '0.45';
    this.#phoneTabsEl.hidden = this.#mode !== 'detail';

    this.#tabBtns.forEach((btn, i) => {
      btn.dataset.active = String(i === this.#tabIdx);
    });

    if (this.#mode === 'search') {
      this.#stepHintEl.textContent = '← → выбрать препарат · 👍 открыть наличие в аптеках';
      this.#phoneBody.innerHTML = '';
      DRUGS.forEach((item, idx) => {
        const row = el('div', 'qrapp-drug-row');
        row.dataset.active = String(idx === this.#drugIdx);
        row.innerHTML = `
          <div class="qrapp-drug-main">
            <div class="qrapp-drug-name">${item.name}</div>
            <div class="qrapp-drug-maker">${item.maker}</div>
          </div>
          <div class="qrapp-drug-price">${item.priceFrom}</div>
        `;
        row.addEventListener('click', () => {
          this.#drugIdx = idx;
          this.openSelected();
        });
        this.#phoneBody.append(row);
      });
      return;
    }

    const tab = DETAIL_TABS[this.#tabIdx];
    this.#stepHintEl.textContent = '← → вкладки (Наличие · Аптеки · Каталог) · ✊ назад к поиску';

    if (tab.id === 'offers') {
      const offersHtml = drug.offers.map(o => `
        <div class="qrapp-offer-row${o.best ? ' is-best' : ''}">
          <div>
            <div class="qrapp-offer-name">${o.pharmacy}</div>
            <div class="qrapp-offer-meta">${o.addr}</div>
            <div class="qrapp-offer-meta">${o.phone}</div>
          </div>
          <div class="qrapp-offer-price">${o.price}</div>
        </div>
      `).join('');
      this.#phoneBody.innerHTML = `
        <div class="qrapp-selected-banner">
          <div class="qrapp-selected-name">${drug.name}</div>
          <div class="qrapp-selected-maker">${drug.maker}</div>
        </div>
        ${offersHtml}
      `;
    } else if (tab.id === 'pharmacies') {
      const listHtml = DISTRICT_PHARMACIES.map(p => `
        <div class="qrapp-pharm-row">
          <div class="qrapp-offer-name">${p.name}</div>
          <div class="qrapp-offer-meta">${p.addr}</div>
          <div class="qrapp-offer-meta">${p.phone}</div>
          <div class="qrapp-pharm-hours">${p.hours}</div>
        </div>
      `).join('');
      this.#phoneBody.innerHTML = `
        <div class="qrapp-selected-banner">
          <div class="qrapp-selected-name">Список всех аптек района</div>
          <div class="qrapp-selected-maker">Борисовский район · режим работы и телефоны</div>
        </div>
        ${listHtml}
      `;
    } else {
      const catHtml = ALL_ITEMS.map(it => `
        <div class="qrapp-drug-row">
          <div class="qrapp-drug-main">
            <div class="qrapp-drug-name">${it.name}</div>
            <div class="qrapp-drug-maker">${it.maker}</div>
          </div>
          <div class="qrapp-drug-price">${it.price}</div>
        </div>
      `).join('');
      this.#phoneBody.innerHTML = `
        <div class="qrapp-selected-banner">
          <div class="qrapp-selected-name">Все лекарства и товары</div>
          <div class="qrapp-selected-maker">Актуальный ассортимент аптеки</div>
        </div>
        ${catHtml}
      `;
    }
  }
}
