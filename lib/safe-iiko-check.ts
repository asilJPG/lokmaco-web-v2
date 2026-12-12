import { withIikoSession } from '@/lib/iiko';
import { resolveIikoCreds } from '@/lib/filial-iiko';
import { categoryById, describeExpense, normalizePeriods } from '@/lib/expense-categories';

/**
 * Внесён ли расход из сейфа в iiko.
 *
 * В iiko такие расходы заводят актами приёма услуг (INCOMING_SERVICE) на
 * счета расходов. Дата акта часто не совпадает с днём выдачи из сейфа (ЗП за
 * 01–10 число проводят 10-го, а выдают 11–13-го; аренду — последним днём
 * месяца), поэтому ищем в окне и по сумме.
 */

export type IikoExpenseDoc = { date: string; doc: string; account: string; amount: number; counteragent: string };

export type IikoCheck =
  | { status: 'found'; doc: IikoExpenseDoc }
  | { status: 'diff'; doc: IikoExpenseDoc; diff: number }
  | { status: 'missing' }
  | { status: 'skip'; reason: string };

/** Сколько дней до/после выдачи может стоять акт в iiko. */
const BEFORE_DAYS = 45;
const AFTER_DAYS = 20;

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
/** Копейки и округления: «22 866 000» в сейфе против «22 865 927» в iiko — одно и то же. */
const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(1000, a * 0.001);

const MONTH_STEMS = ['январ', 'феврал', 'март', 'апрел', 'ма[йяе]', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];

/**
 * Конец периода, за который расход: «01.12–10.12» → 10 декабря, «октябрь» →
 * 31 октября (последний из названных месяцев). Год — от даты выдачи; месяц
 * «из будущего» относим к прошлому году (декабрьская ЗП, выданная в январе).
 */
export function periodEnd(name: string, paidDate: string): string | null {
  const y = Number(paidDate.slice(0, 4));
  const pm = Number(paidDate.slice(5, 7));
  const yearFor = (m: number) => (m > pm + 1 ? y - 1 : y);
  const iso = (yy: number, m: number, d: number) => `${yy}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const norm = normalizePeriods(name);
  const range = [...norm.matchAll(/(\d{2})\.(\d{2})–(\d{2})\.(\d{2})/g)].pop();
  if (range) {
    const m = Number(range[4]);
    return iso(yearFor(m), m, Number(range[3]));
  }
  let last = -1;
  let pos = -1;
  MONTH_STEMS.forEach((stem, i) => {
    for (const mm of name.toLowerCase().matchAll(new RegExp(`(^|[^а-я])${stem}`, 'g'))) {
      if ((mm.index ?? -1) > pos) { pos = mm.index ?? -1; last = i; }
    }
  });
  if (last < 0) return null;
  const m = last + 1;
  const yy = yearFor(m);
  return iso(yy, m, new Date(Date.UTC(yy, m, 0)).getUTCDate());
}

export async function loadIikoExpenseDocs(filialId: number, from: string, to: string): Promise<IikoExpenseDoc[]> {
  const { xml: creds } = await resolveIikoCreds(filialId);
  if (!creds.server || !creds.login) throw new Error('iiko не настроен для филиала');
  return withIikoSession(async (token) => {
    const res = await fetch(`${creds.server}/resto/api/v2/reports/olap`, {
      method: 'POST',
      headers: { Cookie: `key=${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reportType: 'TRANSACTIONS',
        buildSummary: 'false',
        groupByRowFields: ['Account.Name', 'DateTime.DateTyped', 'Document', 'Counteragent.Name'],
        groupByColFields: [],
        aggregateFields: ['Sum.ResignedSum'],
        filters: {
          'DateTime.DateTyped': { filterType: 'DateRange', periodType: 'CUSTOM', from, to: addDays(to, 1), includeLow: 'true', includeHigh: 'false' },
          'Account.Type': { filterType: 'IncludeValues', values: ['EXPENSES', 'OTHER_EXPENSES'] },
          TransactionType: { filterType: 'IncludeValues', values: ['INCOMING_SERVICE'] },
        },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`iiko OLAP: ${res.status}`);
    // Один акт может разноситься на несколько строк (по контрагенту) — складываем по документу и счёту.
    const map = new Map<string, IikoExpenseDoc>();
    for (const r of ((await res.json())?.data ?? []) as Record<string, string>[]) {
      const amount = Number(r['Sum.ResignedSum']) || 0;
      if (amount <= 0 || !r.Document) continue;
      const date = String(r['DateTime.DateTyped']).slice(0, 10);
      const key = `${date}|${r.Document}|${r['Account.Name']}`;
      const cur = map.get(key) || { date, doc: r.Document, account: r['Account.Name'] || '', amount: 0, counteragent: r['Counteragent.Name'] || '' };
      cur.amount += amount;
      map.set(key, cur);
    }
    return [...map.values()];
  }, creds);
}

/**
 * Сопоставление. Каждый акт iiko засчитываем одному расходу: сначала все точные
 * совпадения по сумме (ближайшие по дате), потом для оставшихся — акт той же
 * статьи поблизости, но с другой суммой.
 */
export function matchExpenses<T extends { id: number; date: string; name: string; amount: number; category?: string | null }>(
  expenses: T[],
  docs: IikoExpenseDoc[],
): Map<number, IikoCheck> {
  const used = new Set<IikoExpenseDoc>();
  const out = new Map<number, IikoCheck>();
  // Если в названии есть период («01.12–10.12», «октябрь») — акт ищем возле
  // его конца, а не в широком окне вокруг дня выдачи: иначе ЗП за декабрь
  // «находит» октябрьский акт.
  const anchors = new Map<number, string | null>();
  const anchorOf = (e: T) => {
    if (!anchors.has(e.id)) anchors.set(e.id, periodEnd(e.name, e.date));
    return anchors.get(e.id)!;
  };
  const inWindow = (e: T, d: IikoExpenseDoc) => {
    const a = anchorOf(e);
    return a
      ? d.date >= addDays(a, -7) && d.date <= addDays(a, 15)
      : d.date >= addDays(e.date, -BEFORE_DAYS) && d.date <= addDays(e.date, AFTER_DAYS);
  };

  const byClosest = (e: T, list: IikoExpenseDoc[]) =>
    list.sort((a, b) => daysBetween(a.date, e.date) - daysBetween(b.date, e.date))[0];

  const catOf = (e: T) => categoryById(describeExpense(e.name, e.category).category);
  const sorted = [...expenses].sort((a, b) => b.amount - a.amount);

  // 1. Точная сумма на счёте своей статьи.
  for (const e of sorted) {
    const accounts = catOf(e).iiko;
    if (!accounts.length) continue;
    const doc = byClosest(e, docs.filter((d) => !used.has(d) && inWindow(e, d) && accounts.includes(d.account) && same(e.amount, d.amount)));
    if (doc) { used.add(doc); out.set(e.id, { status: 'found', doc }); }
  }
  // 2. Сумма до сума, но на другом счёте (премию провели как «Офисные расходы»
  //    и т.п.) — внесено, просто не туда; счёт видно в отметке.
  for (const e of sorted) {
    if (out.has(e.id)) continue;
    const doc = byClosest(e, docs.filter((d) => !used.has(d) && inWindow(e, d) && Math.abs(d.amount - e.amount) <= 1000));
    if (doc) { used.add(doc); out.set(e.id, { status: 'found', doc }); }
  }

  // 3. Та же статья рядом, но сумма другая. Берём акт с ближайшей суммой и
  //    только если разница не больше 30% — иначе это другой расход, а этот не внесён.
  for (const e of expenses) {
    if (out.has(e.id)) continue;
    const cat = catOf(e);
    if (!cat.iiko.length) {
      out.set(e.id, cat.id === 'products'
        ? { status: 'skip', reason: 'закуп сверяется по накладным' }
        : { status: 'missing' });
      continue;
    }
    const doc = docs
      // С известным периодом акт своей статьи — почти наверняка тот самый, даже
      // если сумма заметно другая (аренду часто доплачивают переводом, не из сейфа).
      .filter((d) => !used.has(d) && inWindow(e, d) && cat.iiko.includes(d.account)
        && (anchorOf(e) ? d.amount >= e.amount * 0.5 && d.amount <= e.amount * 2 : Math.abs(d.amount - e.amount) <= e.amount * 0.3))
      .sort((a, b) => Math.abs(a.amount - e.amount) - Math.abs(b.amount - e.amount) || daysBetween(a.date, e.date) - daysBetween(b.date, e.date))[0];
    if (doc) {
      used.add(doc);
      out.set(e.id, { status: 'diff', doc, diff: Math.round(doc.amount - e.amount) });
    } else {
      out.set(e.id, { status: 'missing' });
    }
  }
  return out;
}

export async function checkExpensesInIiko<T extends { id: number; date: string; name: string; amount: number; category?: string | null }>(
  filialId: number, expenses: T[],
): Promise<{ checks: Map<number, IikoCheck>; error?: string }> {
  if (!expenses.length) return { checks: new Map() };
  const dates = expenses.map((e) => e.date).sort();
  try {
    const docs = await loadIikoExpenseDocs(filialId, addDays(dates[0], -BEFORE_DAYS), addDays(dates[dates.length - 1], AFTER_DAYS));
    return { checks: matchExpenses(expenses, docs) };
  } catch (e) {
    return { checks: new Map(), error: (e as Error).message };
  }
}
