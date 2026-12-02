// Interactive Online Pharmacy module ("Интернет-аптека · apteka.minfarm.by").
// Hand-landmark gesture control via MediaPipe GestureRecognizer:
//   - Vertical hand flicks (UP / DOWN): spin the centered vertical drum inside the active step
//   - 👍 Thumb_Up hold (0.65s): advance to Next step (or restart on Step 4)
//   - ✊ Closed_Fist hold (0.70s): return to Previous step
// Captures a live portrait snapshot from the kiosk webcam on Step 1 -> Step 2!

import { ONLINE_PRODUCT_IMAGES } from './data/online-product-images.js';

const NEXT_HOLD_MS = 650;
const BACK_HOLD_MS = 700;
const HOLD_GRACE_MS = 220;
const HOLD_RING_R = 16;
const HOLD_RING_CIRC = 2 * Math.PI * HOLD_RING_R;

const STEP_TITLES = [
  { num: '01', label: 'Выбор товара' },
  { num: '02', label: 'Оформление' },
  { num: '03', label: 'Консультация' },
  { num: '04', label: 'Получение' },
];

const DELIVERY_OPTIONS = [
  {
    id: 'courier-card',
    mode: 'courier',
    title: 'Курьером до двери',
    payment: 'Онлайн-оплата картой',
    paymentShort: 'Онлайн картой',
    desc: 'Бесплатно от 50 BYN · в удобный день доставки',
  },
  {
    id: 'courier-erip',
    mode: 'courier',
    title: 'Курьером до двери',
    payment: 'Оплата через ЕРИП',
    paymentShort: 'ЕРИП (E-POS)',
    desc: 'Бесплатно от 50 BYN · быстрый платёж по QR/коду',
  },
  {
    id: 'pickup',
    mode: 'pickup',
    title: 'Самовывоз из аптеки',
    payment: 'Оплата при получении',
    paymentShort: 'При получении',
    desc: '0 BYN · готов к выдаче без очереди по номеру заказа',
  },
];

const PRODUCTS = [
  {
    id: 'supradyn',
    name: 'Супрадин таблетки п/о №30',
    category: 'Витамины',
    meta: 'Поливитаминный комплекс · 30 таблеток',
    price: 48.68,
    img: ONLINE_PRODUCT_IMAGES['supradyn'],
    qa: [
      {
        q: 'Как правильно принимать?',
        a: 'По 1 таблетке в день во время еды, запивая стаканом воды — лучше всего утром во время завтрака.',
      },
      {
        q: 'Сколько длится курс приёма?',
        a: 'Стандартный курс составляет 1 месяц — одной упаковки №30 хватает на полный курс.',
      },
      {
        q: 'Как хранить упаковку?',
        a: 'В оригинальной упаковке при температуре не выше +25 °C, в сухом недоступном для детей месте.',
      },
    ],
  },
  {
    id: 'microlife',
    name: 'Microlife BP-B2 Standard',
    category: 'Медтехника',
    meta: 'Электронный тонометр с адаптером · манжета M',
    price: 167.40,
    img: ONLINE_PRODUCT_IMAGES['microlife'],
    qa: [
      {
        q: 'Как получить точный замер?',
        a: 'Отдохните 5 минут сидя, наденьте манжету на 2 см выше локтевого сгиба на уровне сердца и не разговаривайте во время измерения.',
      },
      {
        q: 'Есть ли гарантия и поверка?',
        a: 'Да, прибор сертифицирован, прошёл первичную поверку и комплектуется официальным гарантийным талоном и сетевым адаптером.',
      },
      {
        q: 'Распознаёт ли прибор аритмию?',
        a: 'Да, технология IHB автоматически предупреждает о нерегулярном пульсе во время измерения давления.',
      },
    ],
  },
  {
    id: 'calcium-d3',
    name: 'Кальций-Д3 Никомед форте №60',
    category: 'Витамины',
    meta: 'Таблетки жевательные · лимон · 500 мг + 400 МЕ',
    price: 43.00,
    img: ONLINE_PRODUCT_IMAGES['calcium-d3'],
    qa: [
      {
        q: 'Как принимать жевательные таблетки?',
        a: 'Таблетки можно разжёвывать или рассасывать во время еды — обычно по 1 таблетке 1–2 раза в день.',
      },
      {
        q: 'В какое время суток лучше пить?',
        a: 'Кальций лучше усваивается во второй половине дня и вечером во время основного приёма пищи.',
      },
      {
        q: 'Как хранить после вскрытия флакона?',
        a: 'Держите флакон плотно закрытым при температуре до +25 °C, защищая от влаги.',
      },
    ],
  },
  {
    id: 'dermedic',
    name: 'Dermedic REDNESS Крем 40 мл',
    category: 'Специальный уход',
    meta: 'Крем-концентрат для кожи с куперозом · 40 мл',
    price: 65.55,
    img: ONLINE_PRODUCT_IMAGES['dermedic'],
    qa: [
      {
        q: 'Как правильно наносить крем?',
        a: 'Наносите тонким слоем утром и вечером на предварительно очищенную кожу лица, избегая интенсивного трения.',
      },
      {
        q: 'Подходит ли как база под макияж?',
        a: 'Да, крем быстро впитывается, уменьшает покраснения и отлично подходит для ежедневного ухода под макияж.',
      },
      {
        q: 'Можно ли использовать зимой?',
        a: 'Да, формула укрепляет защитный барьер и помогает чувствительной коже переносить перепады температур.',
      },
    ],
  },
  {
    id: 'dvit',
    name: 'Д-Вит Ламира 5 000 МЕ №30',
    category: 'Витамины',
    meta: 'Таблетки п/о · Витамин D3 · 30 шт.',
    price: 32.46,
    img: ONLINE_PRODUCT_IMAGES['dvit'],
    qa: [
      {
        q: 'Как лучше принимать витамин D3?',
        a: 'Принимайте в первой половине дня во время приёма пищи — дозировку 5 000 МЕ обычно подбирают по рекомендации врача.',
      },
      {
        q: 'С чем хорошо сочетается?',
        a: 'Витамин D3 жирорастворимый — хорошо усваивается вместе с завтраком и в сочетании с препаратами магния.',
      },
      {
        q: 'Какой срок годности у партии?',
        a: 'Все заказы интернет-аптеки комплектуются свежими сериями со строгим контролем сроков годности.',
      },
    ],
  },
];

const FREE_DELIVERY_THRESHOLD = 50;
const COURIER_FEE = 8;

const FALLBACK_AVATAR_SVG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#e3f0fb"/>
        <stop offset="100%" stop-color="#c6e1f7"/>
      </linearGradient>
    </defs>
    <rect width="120" height="120" fill="url(#g)"/>
    <circle cx="60" cy="46" r="21" fill="#0b84c8" opacity="0.82"/>
    <path d="M24 108c4-22 18-34 36-34s32 12 36 34" fill="#005aa1" opacity="0.82"/>
  </svg>`
)}`;

function formatPrice(val) {
  return val.toFixed(2).replace('.', ',') + ' BYN';
}

function productIconSvg(type) {
  switch (type) {
    case 'capsule':
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="8" y="18" width="32" height="14" rx="7" transform="rotate(-34 24 25)" fill="#e8f3fc" stroke="#005aa1" stroke-width="2.2"/>
        <path d="M18.5 29.5L29.5 18.5" stroke="#0b84c8" stroke-width="2.2"/>
        <circle cx="33" cy="14" r="3" fill="#38a3e8" opacity="0.85"/>
      </svg>`;
    case 'device':
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="9" y="8" width="30" height="32" rx="7" fill="#e8f3fc" stroke="#005aa1" stroke-width="2.2"/>
        <rect x="14" y="13" width="20" height="11" rx="3" fill="#ffffff" stroke="#0b84c8" stroke-width="1.6"/>
        <path d="M16 19h4l2-3 3 6 2-3h5" stroke="#005aa1" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="24" cy="32" r="3.4" fill="#0b84c8"/>
      </svg>`;
    case 'drops':
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <path d="M24 8C24 8 12 21.5 12 29a12 12 0 0 0 24 0c0-7.5-12-21-12-21z" fill="#e8f3fc" stroke="#005aa1" stroke-width="2.2"/>
        <path d="M18.5 30a5.5 5.5 0 0 0 5.5 5.5" stroke="#38a3e8" stroke-width="2.2" stroke-linecap="round"/>
      </svg>`;
    case 'bottle':
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="17" y="7" width="14" height="6" rx="2" fill="#0b84c8"/>
        <rect x="13" y="13" width="22" height="27" rx="5" fill="#e8f3fc" stroke="#005aa1" stroke-width="2.2"/>
        <path d="M24 21v10M19 26h10" stroke="#005aa1" stroke-width="2.4" stroke-linecap="round"/>
      </svg>`;
    default:
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="19" y="7" width="10" height="5" rx="2" fill="#0b84c8"/>
        <rect x="15" y="14" width="18" height="26" rx="6" fill="#e8f3fc" stroke="#005aa1" stroke-width="2.2"/>
        <path d="M35 10l4-2M35 13h5M35 16l4 2" stroke="#38a3e8" stroke-width="1.8" stroke-linecap="round"/>
      </svg>`;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export class OnlinePharmacyView {
  #root;
  #capturePhoto;

  // Interactive state
  #step = 0; // 0..3
  #productIndex = 0;
  #deliveryIndex = 0;
  #questionIndex = 0;
  #visitorPhoto = null;
  #orderCode = '';

  // DOM references
  #stepNodes = [];
  #stepperFill;
  #stepPanels = [];
  #drumCards = [];
  #deliveryNodes = [];
  #questionNodes = [];
  #flashEl;
  #holdHud;
  #holdRingFill;
  #holdIconEl;
  #holdLabelEl;

  // Hand hold gesture state (👍 next / ✊ back — vertical waves come directly from PoseWaveTracker!)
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

  // Step 2 dynamic refs
  #orderCodeEl;
  #orderPhotoEl;
  #orderPhotoNoteEl;
  #orderProdIconEl;
  #orderProdNameEl;
  #orderProdMetaEl;
  #orderProdPriceEl;
  #orderDeliveryValEl;
  #orderPaymentValEl;
  #orderTotalEl;

  // Step 3 chat dynamic refs
  #chatProdBadgeEl;
  #chatUserAvatarEl;
  #chatQuestionEl;
  #chatAnswerEl;
  #chatTypingTimer = null;

  // Step 4 route map + receipt refs
  #routeCanvas;
  #routeCtx;
  #routeStatusEl;
  #routePharmacyPin;
  #routeDestPin;
  #routeDestImg;
  #receiptCodeEl;
  #receiptPhotoEl;
  #receiptStatusEl;
  #receiptProdEl;
  #receiptPayEl;
  #receiptDeliveryEl;
  #receiptTotalEl;

  // Route animation state (only runs on Step 4)
  #routeRaf = null;
  #routeStartAt = 0;
  #routePhase = 'assembling'; // 'assembling' -> 'transit' -> 'arrived'
  #routeDots = [];
  #routeW = 540;
  #routeH = 380;
  #resizeObserver = null;

  constructor({ capturePhoto } = {}) {
    this.#capturePhoto = capturePhoto || (() => null);
    this.#orderCode = this.#makeOrderCode();
    this.#root = this.#buildDOM();
    this.#syncAll();
  }

  get element() {
    return this.#root;
  }

  get step() {
    return this.#step;
  }

  // Called by main.js on every MediaPipe GestureRecognizer hand frame — handles stationary 👍 (Next) and ✊ (Back)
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

    // Measure hand motion speed: a moving waving hand must NEVER trigger a stationary 👍/✊ hold or swallow a wave!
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
      // Clear any accidental 1-frame hold during a horizontal wave!
      this.#holdType = null;
      this.#holdStartAt = null;
      this.#holdProgress = 0;
      this.#syncHoldHud();
      return this.#gestureState(hand, null);
    }

    const isThumbUp = (hand.thumbUp ?? 0) >= 0.48;
    const isFist = !isThumbUp && (hand.fist ?? 0) >= 0.52 && (hand.open ?? 0) < 0.35;
    const activeHold = isThumbUp ? 'next' : (isFist && this.#step > 0 ? 'back' : null);

    if (activeHold) {
      if (!this.#holdLockedUntilRelease && now >= this.#holdCooldownUntil) {
        if (this.#holdType !== activeHold) {
          this.#holdType = activeHold;
          this.#holdStartAt = now;
          this.#holdProgress = 0;
        }
        this.#holdLastSeenAt = now;
        const duration = activeHold === 'next' ? NEXT_HOLD_MS : BACK_HOLD_MS;
        this.#holdProgress = Math.max(0, Math.min(1, (now - this.#holdStartAt) / duration));

        // Only suppress horizontal waves once 👍/✊ has been genuinely held stationary for >= 240ms!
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
          this.stepHorizontal(fired === 'next' ? 1 : -1);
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

  canAcceptWave(now) {
    return this.#holdProgress < 0.36 && now >= this.#waveSuppressUntil;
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
    this.#holdHud.dataset.type = this.#holdType || 'none';
    if (!active) return;

    this.#holdRingFill.style.strokeDashoffset = (HOLD_RING_CIRC * (1 - this.#holdProgress)).toFixed(2);
    const isNext = this.#holdType === 'next';
    this.#holdIconEl.textContent = isNext ? '👍' : '✊';
    this.#holdLabelEl.textContent = isNext
      ? (this.#step === 3 ? 'Новый заказ' : 'Далее')
      : 'Назад';
  }

  destroy() {
    this.#stopRouteAnimation();
    clearTimeout(this.#chatTypingTimer);
    this.#resizeObserver?.disconnect();
  }

  #makeOrderCode() {
    const n = 1000 + Math.floor(Math.random() * 8999);
    return `#MF-26-${n}`;
  }

  // Called on vertical waves (UP / DOWN) or Up/Down arrow keys
  stepVertical(delta) {
    if (this.#step === 0) {
      this.#productIndex = (this.#productIndex + delta + PRODUCTS.length) % PRODUCTS.length;
      this.#questionIndex = 0;
      this.#syncDrum();
      this.#syncOrderCard();
      this.#syncChat(false);
      this.#syncReceipt();
    } else if (this.#step === 1) {
      this.#deliveryIndex = (this.#deliveryIndex + delta + DELIVERY_OPTIONS.length) % DELIVERY_OPTIONS.length;
      this.#syncDeliveryOptions();
      this.#syncOrderCard();
      this.#syncReceipt();
    } else if (this.#step === 2) {
      const qaLen = PRODUCTS[this.#productIndex].qa.length;
      this.#questionIndex = (this.#questionIndex + delta + qaLen) % qaLen;
      this.#syncChat(true);
    }
  }

  // Called on horizontal waves (RIGHT = +1 next step, LEFT = -1 prev step)
  stepHorizontal(delta) {
    if (delta > 0) {
      if (this.#step === 0) {
        // Capture live visitor snapshot from webcam right when advancing from product selection -> order!
        this.#snapVisitorPhoto();
        this.#setStep(1);
      } else if (this.#step < 3) {
        this.#setStep(this.#step + 1);
      } else {
        // On Step 4, wave right starts a fresh order cycle
        this.#orderCode = this.#makeOrderCode();
        this.#visitorPhoto = null;
        this.#questionIndex = 0;
        this.#setStep(0);
      }
    } else if (delta < 0 && this.#step > 0) {
      this.#setStep(this.#step - 1);
    }
  }

  #snapVisitorPhoto() {
    const captured = this.#capturePhoto();
    if (captured) {
      this.#visitorPhoto = captured;
      // Subtle soft shutter flash pulse
      this.#flashEl.classList.remove('active');
      void this.#flashEl.offsetWidth;
      this.#flashEl.classList.add('active');
    }
  }

  #setStep(next) {
    const prev = this.#step;
    this.#step = next;
    this.#syncStepper();
    this.#syncPanels(prev);

    if (next === 1) {
      this.#syncOrderCard();
    } else if (next === 2) {
      this.#syncChat(true);
    } else if (next === 3) {
      this.#syncReceipt();
      this.#startRouteAnimation();
    }

    if (next !== 3) {
      this.#stopRouteAnimation();
    }
  }

  #buildDOM() {
    const wrap = el('div', 'scene op-scene');

    // Subtle soft flash overlay when snapping visitor portrait
    this.#flashEl = el('div', 'op-shutter-flash');
    this.#flashEl.setAttribute('aria-hidden', 'true');

    // Top 4-station illuminated stepper
    const stepper = el('header', 'op-stepper');
    const track = el('div', 'op-stepper-track');
    this.#stepperFill = el('div', 'op-stepper-fill');
    track.append(this.#stepperFill);
    const items = el('div', 'op-stepper-items');
    this.#stepNodes = STEP_TITLES.map(item => {
      const node = el('div', 'op-step-pill');
      node.innerHTML = `<span class="op-step-num mono">${item.num}</span><span class="op-step-label">${item.label}</span>`;
      items.append(node);
      return node;
    });
    stepper.append(track, items);

    // 4-step deck container
    const deck = el('div', 'op-deck');
    const p1 = this.#buildStep1();
    const p2 = this.#buildStep2();
    const p3 = this.#buildStep3();
    const p4 = this.#buildStep4();
    this.#stepPanels = [p1, p2, p3, p4];
    deck.append(p1, p2, p3, p4);

    // Floating circular progress pill for 👍 Next / ✊ Back hold confirmation (hidden when idle)
    this.#holdHud = el('div', 'op-hold-hud');
    this.#holdHud.dataset.active = 'false';
    this.#holdHud.innerHTML = `
      <div class="op-hold-ring">
        <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
          <circle class="op-hold-bg" cx="20" cy="20" r="${HOLD_RING_R}" />
          <circle class="op-hold-fill" cx="20" cy="20" r="${HOLD_RING_R}" />
        </svg>
        <span class="op-hold-icon" aria-hidden="true">👍</span>
      </div>
      <span class="op-hold-label">Далее</span>
    `;
    this.#holdRingFill = this.#holdHud.querySelector('.op-hold-fill');
    this.#holdRingFill.style.strokeDasharray = String(HOLD_RING_CIRC);
    this.#holdRingFill.style.strokeDashoffset = String(HOLD_RING_CIRC);
    this.#holdIconEl = this.#holdHud.querySelector('.op-hold-icon');
    this.#holdLabelEl = this.#holdHud.querySelector('.op-hold-label');

    wrap.append(stepper, this.#holdHud, deck, this.#flashEl);
    return wrap;
  }

  #buildStep1() {
    const panel = el('section', 'op-panel op-panel-1');
    panel.innerHTML = `
      <div class="op-step1-layout">
        <div class="op-step1-head">
          <div class="op-step1-title-block">
            <h1 class="op-heading">Интернет-аптека</h1>
            <p class="op-lead">Выбирайте лекарственные средства, витамины и медтехнику онлайн 24/7 на&nbsp;<strong>apteka.minfarm.by</strong>.</p>
          </div>
          <div class="op-perks">
            <div class="op-perk-card">
              <div class="op-perk-title">Доставка 0 BYN</div>
              <div class="op-perk-sub">Бесплатно курьером при заказе от 50 BYN</div>
            </div>
            <div class="op-perk-card">
              <div class="op-perk-title">Заказ 24/7</div>
              <div class="op-perk-sub">Оплата онлайн, через ЕРИП или при получении</div>
            </div>
          </div>
        </div>
        <div class="op-hcarousel-wrap op-hcarousel-products">
          <div class="op-hcarousel op-drum"></div>
        </div>
      </div>
    `;

    const drum = panel.querySelector('.op-drum');
    this.#drumCards = PRODUCTS.map(prod => {
      const card = el('article', 'op-prod-card');
      const freeTag = prod.price >= FREE_DELIVERY_THRESHOLD
        ? `<span class="op-free-tag">Доставка 0 BYN</span>`
        : '';
      card.innerHTML = `
        <div class="op-prod-media">
          <img class="op-prod-img" src="${prod.img}" alt="${prod.name}" draggable="false" />
        </div>
        <div class="op-prod-body">
          <div class="op-prod-top">
            <span class="op-prod-cat mono">${prod.category}</span>
            ${freeTag}
          </div>
          <div class="op-prod-name">${prod.name}</div>
          <div class="op-prod-meta">${prod.meta}</div>
          <div class="op-prod-price">${formatPrice(prod.price)}</div>
        </div>
      `;
      drum.append(card);
      return card;
    });

    return panel;
  }

  #buildStep2() {
    const panel = el('section', 'op-panel op-panel-2');
    panel.innerHTML = `
      <div class="op-grid">
        <div class="op-col-copy">
          <h1 class="op-heading">Оформление заказа</h1>
          <div class="op-drum-wrap op-drum-delivery">
            <div class="op-drum op-option-list"></div>
          </div>
        </div>
        <div class="op-col-stage">
          <div class="op-order-card">
            <div class="op-order-head">
              <span class="op-order-code mono"></span>
              <span class="op-order-badge"><i class="op-live-dot"></i>Оформление онлайн</span>
            </div>
            <div class="op-order-customer">
              <div class="op-avatar-ring">
                <img class="op-order-photo" alt="Покупатель" />
              </div>
              <div class="op-customer-info">
                <div class="op-customer-title">Ваш заказ</div>
                <div class="op-customer-sub"></div>
              </div>
            </div>
            <div class="op-order-item">
              <div class="op-order-item-icon"></div>
              <div class="op-order-item-body">
                <div class="op-order-item-name"></div>
                <div class="op-order-item-meta"></div>
              </div>
              <div class="op-order-item-price"></div>
            </div>
            <div class="op-order-summary">
              <div class="op-sum-row"><span>Доставка</span><strong class="op-sum-delivery"></strong></div>
              <div class="op-sum-row"><span>Оплата</span><strong class="op-sum-payment"></strong></div>
              <div class="op-sum-row op-sum-total"><span>Итого к оплате</span><strong class="op-sum-total-val"></strong></div>
            </div>
          </div>
        </div>
      </div>
    `;

    const list = panel.querySelector('.op-option-list');
    this.#deliveryNodes = DELIVERY_OPTIONS.map(opt => {
      const item = el('div', 'op-option-card');
      item.innerHTML = `
        <span class="op-option-dot"></span>
        <div class="op-option-body">
          <div class="op-option-title">${opt.title} · <span>${opt.payment}</span></div>
          <div class="op-option-desc">${opt.desc}</div>
        </div>
      `;
      list.append(item);
      return item;
    });

    this.#orderCodeEl = panel.querySelector('.op-order-code');
    this.#orderPhotoEl = panel.querySelector('.op-order-photo');
    this.#orderPhotoNoteEl = panel.querySelector('.op-customer-sub');
    this.#orderProdIconEl = panel.querySelector('.op-order-item-icon');
    this.#orderProdNameEl = panel.querySelector('.op-order-item-name');
    this.#orderProdMetaEl = panel.querySelector('.op-order-item-meta');
    this.#orderProdPriceEl = panel.querySelector('.op-order-item-price');
    this.#orderDeliveryValEl = panel.querySelector('.op-sum-delivery');
    this.#orderPaymentValEl = panel.querySelector('.op-sum-payment');
    this.#orderTotalEl = panel.querySelector('.op-sum-total-val');

    return panel;
  }

  #buildStep3() {
    const panel = el('section', 'op-panel op-panel-3');
    panel.innerHTML = `
      <div class="op-grid">
        <div class="op-col-copy">
          <h1 class="op-heading">Фармацевтическая консультация</h1>
          <div class="op-drum-wrap op-drum-questions">
            <div class="op-drum op-q-list"></div>
          </div>
          <div class="op-verified-pill">
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle cx="10" cy="10" r="9" fill="#005aa1"/>
              <path d="M6.2 10.2l2.5 2.5 5.1-5.4" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span>Заказ проверен специалистом Минской Фармации</span>
          </div>
        </div>
        <div class="op-col-stage">
          <div class="op-chat-card">
            <div class="op-chat-head">
              <div class="op-pharm-avatar" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
                </svg>
              </div>
              <div class="op-chat-meta">
                <div class="op-chat-name">Анна · Провизор</div>
                <div class="op-chat-online"><i class="op-live-dot op-live-dot-green"></i>Консультация по телефону</div>
              </div>
              <span class="op-chat-prod-badge"></span>
            </div>
            <div class="op-chat-thread">
              <div class="op-msg op-msg-user">
                <div class="op-bubble op-bubble-user"></div>
                <img class="op-chat-user-avatar" alt="Вы" />
              </div>
              <div class="op-msg op-msg-pharm">
                <div class="op-pharm-mini" aria-hidden="true">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Zm0 0a9 9 0 1 1 18 0m0 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z"/>
                    <path d="M21 16v2a4 4 0 0 1-4 4h-5"/>
                  </svg>
                </div>
                <div class="op-bubble op-bubble-pharm"></div>
              </div>
              <div class="op-chat-confirm">
                <span>✓ Наличие в аптеке подтверждено · Заказ готов к отправке</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    const qList = panel.querySelector('.op-q-list');
    this.#questionNodes = [0, 1, 2].map(() => {
      const node = el('div', 'op-q-pill');
      node.innerHTML = `<span class="op-option-dot"></span><span class="op-q-text"></span>`;
      qList.append(node);
      return node;
    });

    this.#chatProdBadgeEl = panel.querySelector('.op-chat-prod-badge');
    this.#chatUserAvatarEl = panel.querySelector('.op-chat-user-avatar');
    this.#chatQuestionEl = panel.querySelector('.op-bubble-user');
    this.#chatAnswerEl = panel.querySelector('.op-bubble-pharm');

    return panel;
  }

  #buildStep4() {
    const panel = el('section', 'op-panel op-panel-4');
    panel.innerHTML = `
      <div class="op-grid op-grid-final">
        <div class="op-map-card">
          <div class="op-map-top">
            <span class="op-map-status"><i class="op-live-dot"></i><span class="op-map-status-text">Сборка заказа в аптеке…</span></span>
          </div>
          <div class="op-route-stage">
            <canvas class="op-route-canvas"></canvas>
            <div class="op-map-pin op-pin-pharmacy">
              <span class="op-pin-cross">+</span>
              <span class="op-pin-caption">Аптека</span>
            </div>
            <div class="op-map-pin op-pin-dest">
              <img class="op-pin-photo" alt="Получатель" />
              <span class="op-pin-caption">Вы</span>
            </div>
          </div>
        </div>

        <div class="op-receipt-card">
          <div class="op-receipt-head">
            <img class="op-receipt-photo" alt="Покупатель" />
            <div class="op-receipt-meta">
              <div class="op-receipt-code mono"></div>
              <div class="op-receipt-status"></div>
            </div>
          </div>
          <div class="op-receipt-rows">
            <div class="op-receipt-row"><span>Товар</span><strong class="op-r-prod"></strong></div>
            <div class="op-receipt-row"><span>Получение</span><strong class="op-r-del"></strong></div>
            <div class="op-receipt-row"><span>Оплата</span><strong class="op-r-pay"></strong></div>
            <div class="op-receipt-row op-receipt-total"><span>Итого</span><strong class="op-r-total"></strong></div>
          </div>
          <div class="op-qr-box">
            <div class="op-qr-frame">
              <img class="op-qr-img" src="./assets/art/qr-apteka.svg" alt="QR-код apteka.minfarm.by" />
            </div>
            <div class="op-qr-copy">
              <div class="op-qr-domain">apteka.minfarm.by</div>
              <div class="op-qr-caption">Официальная интернет-аптека РУП «Минская Фармация» · заказ 24/7</div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.#routeCanvas = panel.querySelector('.op-route-canvas');
    this.#routeCtx = this.#routeCanvas.getContext('2d');
    this.#routeStatusEl = panel.querySelector('.op-map-status-text');
    this.#routePharmacyPin = panel.querySelector('.op-pin-pharmacy');
    this.#routeDestPin = panel.querySelector('.op-pin-dest');
    this.#routeDestImg = panel.querySelector('.op-pin-photo');

    this.#receiptCodeEl = panel.querySelector('.op-receipt-code');
    this.#receiptPhotoEl = panel.querySelector('.op-receipt-photo');
    this.#receiptStatusEl = panel.querySelector('.op-receipt-status');
    this.#receiptProdEl = panel.querySelector('.op-r-prod');
    this.#receiptDeliveryEl = panel.querySelector('.op-r-del');
    this.#receiptPayEl = panel.querySelector('.op-r-pay');
    this.#receiptTotalEl = panel.querySelector('.op-r-total');

    const routeStage = panel.querySelector('.op-route-stage');
    this.#resizeObserver = new ResizeObserver(() => this.#resizeRouteCanvas());
    this.#resizeObserver.observe(routeStage);

    return panel;
  }

  #syncAll() {
    this.#syncStepper();
    this.#syncPanels(0);
    this.#syncDrum();
    this.#syncDeliveryOptions();
    this.#syncOrderCard();
    this.#syncChat(false);
    this.#syncReceipt();
  }

  #syncStepper() {
    const pct = (this.#step / (STEP_TITLES.length - 1)) * 100;
    this.#stepperFill.style.width = pct.toFixed(1) + '%';
    this.#stepNodes.forEach((node, idx) => {
      node.dataset.state = idx < this.#step ? 'done' : idx === this.#step ? 'active' : 'pending';
    });
  }

  #syncPanels() {
    this.#stepPanels.forEach((panel, idx) => {
      panel.dataset.pos = idx < this.#step ? 'before' : idx === this.#step ? 'active' : 'after';
    });
  }

  #positionCarousel(nodes, activeIndex, spacingX) {
    const total = nodes.length;
    nodes.forEach((node, idx) => {
      let off = idx - activeIndex;
      if (off > total / 2) off -= total;
      if (off < -total / 2) off += total;
      const absOff = Math.abs(off);
      const x = off * spacingX;
      const scale = absOff === 0 ? 1 : absOff === 1 ? 0.85 : 0.72;
      const opacity = absOff === 0 ? 1 : absOff === 1 ? 0.44 : 0;
      node.style.transform = `translate3d(${x}px, 0, 0) scale(${scale})`;
      node.style.opacity = String(opacity);
      node.style.zIndex = String(10 - absOff);
      node.dataset.active = String(absOff === 0);
    });
  }

  #syncDrum() {
    this.#positionCarousel(this.#drumCards, this.#productIndex, 385);
  }

  #syncDeliveryOptions() {
    this.#positionCarousel(this.#deliveryNodes, this.#deliveryIndex, 275);
  }

  #calcTotals() {
    const prod = PRODUCTS[this.#productIndex];
    const del = DELIVERY_OPTIONS[this.#deliveryIndex];
    const fee = del.mode === 'pickup' || prod.price >= FREE_DELIVERY_THRESHOLD ? 0 : COURIER_FEE;
    return { prod, del, fee, total: prod.price + fee };
  }

  #avatarSrc() {
    return this.#visitorPhoto || FALLBACK_AVATAR_SVG;
  }

  #syncOrderCard() {
    const { prod, del, fee, total } = this.#calcTotals();
    this.#orderCodeEl.textContent = this.#orderCode;
    this.#orderPhotoEl.src = this.#avatarSrc();
    this.#orderPhotoNoteEl.textContent = this.#visitorPhoto
      ? 'Фото покупателя с камеры стенда'
      : 'Оформление на apteka.minfarm.by';
    this.#orderProdIconEl.innerHTML = `<img class="op-prod-img" src="${prod.img}" alt="${prod.name}" draggable="false" />`;
    this.#orderProdNameEl.textContent = prod.name;
    this.#orderProdMetaEl.textContent = prod.meta;
    this.#orderProdPriceEl.textContent = formatPrice(prod.price);
    this.#orderDeliveryValEl.textContent = fee === 0 ? 'Бесплатно' : formatPrice(fee);
    this.#orderDeliveryValEl.dataset.free = String(fee === 0);
    this.#orderPaymentValEl.textContent = del.paymentShort;
    this.#orderTotalEl.textContent = formatPrice(total);
  }

  #syncChat(animateTyping) {
    const prod = PRODUCTS[this.#productIndex];
    const qa = prod.qa;
    const item = qa[this.#questionIndex] || qa[0];

    this.#chatProdBadgeEl.textContent = prod.name;
    this.#chatUserAvatarEl.src = this.#avatarSrc();
    this.#questionNodes.forEach((node, idx) => {
      const qObj = qa[idx];
      node.querySelector('.op-q-text').textContent = qObj ? qObj.q : '';
    });
    this.#positionCarousel(this.#questionNodes, this.#questionIndex, 265);

    this.#chatQuestionEl.textContent = item.q;
    clearTimeout(this.#chatTypingTimer);
    if (animateTyping) {
      this.#chatAnswerEl.classList.add('typing');
      this.#chatAnswerEl.innerHTML = '<span class="op-typing-dots"><i></i><i></i><i></i></span>';
      this.#chatTypingTimer = setTimeout(() => {
        this.#chatAnswerEl.classList.remove('typing');
        this.#chatAnswerEl.textContent = item.a;
      }, 280);
    } else {
      this.#chatAnswerEl.classList.remove('typing');
      this.#chatAnswerEl.textContent = item.a;
    }
  }

  #syncReceipt() {
    const { prod, del, total } = this.#calcTotals();
    this.#receiptCodeEl.textContent = this.#orderCode;
    this.#receiptPhotoEl.src = this.#avatarSrc();
    this.#routeDestImg.src = this.#avatarSrc();
    this.#receiptProdEl.textContent = prod.name;
    this.#receiptDeliveryEl.textContent = del.title;
    this.#receiptPayEl.textContent = del.paymentShort;
    this.#receiptTotalEl.textContent = formatPrice(total);
    this.#receiptStatusEl.textContent = 'Сборка заказа';
  }

  #resizeRouteCanvas() {
    if (!this.#routeCanvas) return;
    const parent = this.#routeCanvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(260, Math.round(rect.width || 520));
    const h = Math.max(240, Math.round(rect.height || 360));
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.#routeW = w;
    this.#routeH = h;
    this.#routeCanvas.width = Math.round(w * dpr);
    this.#routeCanvas.height = Math.round(h * dpr);
    this.#routeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Seed clean dot-matrix grid matching the 3D Pharmacy Map aesthetic
    this.#routeDots = [];
    const step = 18;
    for (let y = 14; y < h - 10; y += step) {
      for (let x = 14; x < w - 10; x += step) {
        const nx = (x / w) * 2 - 1;
        const ny = (y / h) * 2 - 1;
        const dist = Math.hypot(nx * 0.92, ny * 1.05);
        if (dist > 1.08) continue;
        // Soft organic cluster density
        const wave = Math.sin(x * 0.032) * Math.cos(y * 0.028);
        const alpha = Math.max(0.06, (1 - dist * 0.72) * (0.22 + 0.14 * wave));
        const r = dist < 0.55 ? 1.85 : 1.35;
        this.#routeDots.push({ x, y, r, alpha });
      }
    }
  }

  #startRouteAnimation() {
    this.#stopRouteAnimation();
    this.#resizeRouteCanvas();
    this.#routeStartAt = performance.now();
    this.#routePhase = 'assembling';
    this.#routeStatusEl.textContent = 'Сборка заказа в аптеке…';
    this.#receiptStatusEl.textContent = 'Сборка заказа';
    this.#routePharmacyPin.dataset.active = 'true';
    this.#routeDestPin.dataset.arrived = 'false';

    const tick = now => {
      this.#routeRaf = requestAnimationFrame(tick);
      this.#drawRouteFrame(now);
    };
    this.#routeRaf = requestAnimationFrame(tick);
  }

  #stopRouteAnimation() {
    if (this.#routeRaf !== null) {
      cancelAnimationFrame(this.#routeRaf);
      this.#routeRaf = null;
    }
  }

  #bezierPoint(p0, p1, p2, p3, t) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    return {
      x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
      y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
    };
  }

  #drawRouteFrame(now) {
    const ctx = this.#routeCtx;
    const w = this.#routeW;
    const h = this.#routeH;
    const elapsed = (now - this.#routeStartAt) / 1000;
    const assembleSec = 2.2;
    const travelSec = 3.0;
    const isPickup = DELIVERY_OPTIONS[this.#deliveryIndex].mode === 'pickup';

    // Phase 1 (0 .. 2.2s): pulsing right on the Pharmacy pin while assembling the order
    // Phase 2 (2.2 .. 5.2s): courier in transit (Pharmacy -> You) or customer heading to pickup (You -> Pharmacy)
    // Phase 3 (> 5.2s): arrived!
    const inAssembly = elapsed < assembleSec;
    const rawT = inAssembly ? 0 : Math.min(1, (elapsed - assembleSec) / travelSec);
    const progress = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;

    if (!inAssembly && rawT < 1 && this.#routePhase !== 'transit') {
      this.#routePhase = 'transit';
      this.#routePharmacyPin.dataset.active = 'false';
      this.#routeStatusEl.textContent = isPickup ? 'Готов к выдаче · В пути в аптеку…' : 'Курьер в пути…';
      this.#receiptStatusEl.textContent = isPickup ? 'Готов к выдаче' : 'В пути';
    } else if (rawT >= 1 && this.#routePhase !== 'arrived') {
      this.#routePhase = 'arrived';
      this.#routePharmacyPin.dataset.active = isPickup ? 'true' : 'false';
      this.#routeDestPin.dataset.arrived = isPickup ? 'false' : 'true';
      this.#routeStatusEl.textContent = isPickup ? 'Заказ получен без очереди' : 'Заказ доставлен';
      this.#receiptStatusEl.textContent = isPickup ? 'Готов к выдаче' : 'Заказ доставлен';
    }

    ctx.clearRect(0, 0, w, h);

    // 1. Corporate-blue dot-matrix map background
    for (let i = 0; i < this.#routeDots.length; i++) {
      const d = this.#routeDots[i];
      ctx.fillStyle = `rgba(0, 98, 174, ${d.alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fill();
    }

    const p0 = { x: w * 0.18, y: h * 0.74 };
    const p1 = { x: w * 0.36, y: h * 0.24 };
    const p2 = { x: w * 0.60, y: h * 0.78 };
    const p3 = { x: w * 0.81, y: h * 0.28 };

    // 2. Full planned dashed path
    ctx.save();
    ctx.setLineDash([5, 6]);
    ctx.strokeStyle = 'rgba(0, 90, 161, 0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    ctx.stroke();
    ctx.restore();

    // During assembly: stay strictly at the Pharmacy pin with soft concentric pulse waves!
    if (inAssembly) {
      for (let k = 0; k < 2; k++) {
        const ringT = ((elapsed * 0.85) + k * 0.5) % 1;
        const ringR = 24 + ringT * 44;
        const ringAlpha = (1 - ringT) * 0.46;
        ctx.strokeStyle = `rgba(11, 132, 200, ${ringAlpha.toFixed(3)})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(p0.x, p0.y, ringR, 0, Math.PI * 2);
        ctx.stroke();
      }
      return;
    }

    // 3. Glowing completed route trail (Pharmacy -> You for courier, You -> Pharmacy for pickup)
    const steps = 48;
    const maxStep = Math.max(1, Math.round(steps * progress));
    ctx.save();
    ctx.strokeStyle = '#0b84c8';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i <= maxStep; i++) {
      const frac = i / steps;
      const tCurve = isPickup ? 1 - frac : frac;
      const pt = this.#bezierPoint(p0, p1, p2, p3, tCurve);
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();
    ctx.restore();

    // 4. Moving glowing dot OR arrival ripple at target pin
    const curT = isPickup ? 1 - progress : progress;
    const cur = this.#bezierPoint(p0, p1, p2, p3, curT);
    if (this.#routePhase === 'transit') {
      const pulseR = 14 + Math.sin(elapsed * 7) * 4;
      const halo = ctx.createRadialGradient(cur.x, cur.y, 2, cur.x, cur.y, pulseR);
      halo.addColorStop(0, 'rgba(56, 163, 232, 0.55)');
      halo.addColorStop(1, 'rgba(56, 163, 232, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cur.x, cur.y, pulseR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cur.x, cur.y, 6.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#005aa1';
      ctx.beginPath();
      ctx.arc(cur.x, cur.y, 4.2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const targetPin = isPickup ? p0 : p3;
      const ringT = ((elapsed - assembleSec - travelSec) * 0.55) % 1;
      const ringR = 26 + ringT * 46;
      const ringAlpha = (1 - ringT) * 0.42;
      ctx.strokeStyle = `rgba(11, 132, 200, ${ringAlpha.toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(targetPin.x, targetPin.y, ringR, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}
