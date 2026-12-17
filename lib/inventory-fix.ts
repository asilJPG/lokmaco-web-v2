/**
 * Фикс инвентаризации: ищем пропущенные или лишние внутренние перемещения.
 *
 * Весь товар приходит на Основной склад и оттуда расходится по складам.
 * Смеси — исключение: их отдаёт Заготовочный цех (а он сам берёт с Основного).
 * Поэтому если по одному товару на складе-источнике недостача, а на другом
 * складе такой же излишек, — товар физически ушёл, а перемещение не создали.
 * Обратное (на источнике излишек, на другом складе недостача) — перемещение
 * провели, а товар не ушёл, или провели лишнее/двойное. Сюда же попадает
 * случай «книжный остаток на Основном −11, по факту 0».
 *
 * Разница строки = факт − книжный остаток: минус — недостача, плюс — излишек.
 * Чистая логика без сети и базы — данные подставляет роут.
 */

export type FixStore = { id: string; name: string };

/** Одна посчитанная строка инвентаризации. */
export type FixLine = {
  store: FixStore;
  doc_id: number;
  doc_date: string;
  product_id: string;
  product_name: string;
  unit: string;
  /** Факт − книжный остаток. */
  diff: number;
};

export type FixKind = 'missing_transfer' | 'extra_transfer';

export type FixMove = {
  /** Склад, куда товар ушёл (или куда провели лишнее). */
  target: string;
  /** Сколько переместить (или сторнировать) по этому складу. */
  qty: number;
  /** Разница этого склада по инвентаризации. */
  target_diff: number;
};

/** Один товар на одном складе-источнике и раскидка его разницы по складам. */
export type FixGroup = {
  kind: FixKind;
  product_id: string;
  product_name: string;
  unit: string;
  /** Склад-источник: Основной склад или, для смесей, Заготовочный цех. */
  source: string;
  source_diff: number;
  moves: FixMove[];
  /** Что осталось на источнике после раскидки: не объясняется перемещениями. */
  source_left: number;
  /** Встречные разницы на складах, которые источник не покрыл. */
  targets_left: { store: string; left: number }[];
  docs: number[];
  dates: string[];
};

const EPS = 0.0005;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const low = (s: string) => s.trim().toLowerCase();

export function isMainStore(name: string): boolean {
  return low(name).includes('основной');
}

export function isPrepStore(name: string): boolean {
  return low(name).includes('заготов');
}

/** Смеси идут с Заготовочного цеха, остальное — с Основного склада. */
export function isMix(productName: string): boolean {
  return /смес/i.test(productName);
}

type Agg = { store: FixStore; diff: number; docs: Set<number>; dates: Set<string> };

/**
 * Сводим строки по (товар, склад): если склад пересчитывали за период
 * несколько раз, разницы складываются — каждая инвентаризация поправляет
 * учёт на свою величину.
 */
function aggregate(lines: FixLine[]) {
  const byProduct = new Map<string, { name: string; unit: string; stores: Map<string, Agg> }>();
  for (const l of lines) {
    if (!l.product_id || !Number.isFinite(l.diff) || Math.abs(l.diff) <= EPS) continue;
    let p = byProduct.get(l.product_id);
    if (!p) { p = { name: l.product_name, unit: l.unit, stores: new Map() }; byProduct.set(l.product_id, p); }
    const key = l.store.id || low(l.store.name);
    let a = p.stores.get(key);
    if (!a) { a = { store: l.store, diff: 0, docs: new Set(), dates: new Set() }; p.stores.set(key, a); }
    a.diff += l.diff;
    a.docs.add(l.doc_id);
    a.dates.add(l.doc_date);
  }
  return byProduct;
}

export function findFixPlan(lines: FixLine[]): FixGroup[] {
  const out: FixGroup[] = [];
  for (const [product_id, p] of aggregate(lines)) {
    const stores = [...p.stores.values()].map((a) => ({ ...a, left: a.diff }));
    // У смесей источник — Заготовочный цех, у остального — Основной склад.
    // Второй источник проверяем следом: Заготовочный цех сам получает с
    // Основного, и пересортица бывает на обоих плечах.
    const order = isMix(p.name) ? [isPrepStore, isMainStore] : [isMainStore, isPrepStore];
    for (const isSource of order) {
      const src = stores.find((s) => isSource(s.store.name));
      if (!src || Math.abs(src.left) <= EPS) continue;
      const sign = src.left < 0 ? -1 : 1; // −1: недостача на источнике
      // Не один в один: недостачу источника раскидываем по всем складам со
      // встречной разницей, пока на источнике не станет ноль.
      const targets = stores
        .filter((s) => s !== src && s.left * sign < -EPS)
        .sort((a, b) => Math.abs(b.left) - Math.abs(a.left));
      if (targets.length === 0) continue;
      const diffBefore = src.left;
      const moves: FixMove[] = [];
      const docs = new Set(src.docs);
      const dates = new Set(src.dates);
      for (const t of targets) {
        if (Math.abs(src.left) <= EPS) break;
        const qty = Math.min(Math.abs(src.left), Math.abs(t.left));
        moves.push({ target: t.store.name, qty: r3(qty), target_diff: r3(t.diff) });
        src.left -= sign * qty;
        t.left += sign * qty;
        t.docs.forEach((d) => docs.add(d));
        t.dates.forEach((d) => dates.add(d));
      }
      out.push({
        kind: sign < 0 ? 'missing_transfer' : 'extra_transfer',
        product_id,
        product_name: p.name,
        unit: p.unit,
        source: src.store.name,
        source_diff: r3(diffBefore),
        moves,
        source_left: Math.abs(src.left) <= EPS ? 0 : r3(src.left),
        targets_left: targets
          .filter((t) => Math.abs(t.left) > EPS && moves.some((m) => m.target === t.store.name))
          .map((t) => ({ store: t.store.name, left: r3(t.left) })),
        docs: [...docs],
        dates: [...dates].sort(),
      });
    }
  }
  out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'missing_transfer' ? -1 : 1)
    || a.source.localeCompare(b.source, 'ru') || a.product_name.localeCompare(b.product_name, 'ru'));
  return out;
}
