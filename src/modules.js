const modules = {
  regions: {
    id: 'regions',
    name: 'Карта аптек области',
    chip: 'Карта аптек области · 235',
    title: ['СТРУКТУРА', 'АПТЕК'],
    caption: '235 аптек в 23 районах Минской области',
    width: 622,
    interactive: 'map',
  },
  online: {
    id: 'online',
    name: 'Интернет-аптека',
    chip: 'Интернет-аптека',
    title: ['ИНТЕРНЕТ-', 'АПТЕКА'],
    caption: 'Поиск наличия и бронирование лекарственных средств онлайн',
    width: 612,
    interactive: 'online',
  },
  rx: {
    id: 'rx',
    name: 'Электронные рецепты',
    chip: 'Электронные рецепты',
    title: ['ЭЛЕКТРОННЫЕ', 'РЕЦЕПТЫ'],
    caption: 'Единый цифровой контур отпуска по электронному рецепту',
    width: 571,
    interactive: 'rx',
  },
  fortune: {
    id: 'fortune',
    name: 'Колесо фортуны',
    chip: 'Колесо фортуны',
    title: ['КОЛЕСО', 'ФОРТУНЫ'],
    caption: 'Махните рукой влево или вправо, чтобы раскрутить колесо и выиграть приз',
    width: 600,
    interactive: 'fortune',
  },
  info169: {
    id: 'info169',
    name: 'Справочная аптек 169',
    chip: 'Справочная аптек · 169',
    title: ['СПРАВОЧНАЯ', 'АПТЕК 169'],
    caption: 'Наличие, цены, бронирование и доставка препаратов в удобную аптеку по номеру 169',
    width: 600,
    interactive: 'info169',
  },
  qrapp: {
    id: 'qrapp',
    name: 'Инфокиоск по QR в аптеке',
    chip: 'Инфокиоск · minfarm.by/app',
    title: ['ИНФОКИОСК', 'В ТЕЛЕФОНЕ'],
    caption: 'Ассортимент, цены и наличие в этой и ближайших аптеках по QR-коду без очереди',
    width: 600,
    interactive: 'qrapp',
  },
};

export const HOME_MODULE = { id: 'home', name: 'Главный экран' };
export const FORTUNE_SUPER_MODULE = { ...modules.fortune, superFirst: true };
export const MODULES = Object.values(modules);
const byCode = new Map([
  ...MODULES.map(module => ['MF:1:' + module.id.toUpperCase(), module]),
  ['MF:1:FORTUNE:SUPER', FORTUNE_SUPER_MODULE],
  ['MF:1:HOME', HOME_MODULE],
]);
const HOLD_MS = 500;
const MAX_SAMPLE_GAP_MS = 480;

export function moduleForCode(code) {
  return byCode.get(code);
}

export function moduleById(id) {
  return modules[id] || null;
}

export class CardReader {
  #candidate = null;
  #candidateAt = 0;
  #accepted = null;
  #seenAt = -Infinity;
  #progress = 0;

  get progress() {
    return this.#progress;
  }

  reset() {
    this.#candidate = null;
    this.#accepted = null;
    this.#seenAt = -Infinity;
    this.#progress = 0;
  }

  read(code, now) {
    const module = moduleForCode(code);
    if (!module) {
      this.#candidate = null;
      this.#progress = 0;
      if (now - this.#seenAt > 500) this.#accepted = null;
      return null;
    }

    const gap = now - this.#seenAt;
    this.#seenAt = now;
    if (code === this.#accepted) {
      this.#candidate = null;
      this.#progress = 1;
      return null;
    }
    if (this.#candidate !== code || gap > MAX_SAMPLE_GAP_MS) {
      this.#candidate = code;
      this.#candidateAt = now;
      this.#progress = 0;
      return null;
    }

    this.#progress = Math.min(1, (now - this.#candidateAt) / HOLD_MS);
    if (this.#progress < 1) return null;
    this.#candidate = null;
    this.#accepted = code;
    return module;
  }

  get lastSeenAt() {
    return this.#seenAt;
  }
}
