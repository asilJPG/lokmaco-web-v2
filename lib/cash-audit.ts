/**
 * Аудит кассы: заказы, где сумму «съели» после того, как гость увидел счёт.
 *
 * Схема, которую ловим: пробили пречек → гость оплатил → кассир отменил пречек,
 * удалил блюда (обычно «без списания») и закрыл заказ на меньшую сумму, а
 * разницу забрал. В OLAP этого не видно — там только итог. Видно в журнале
 * событий iiko (`/resto/api/events`), где каждый шаг лежит отдельно.
 *
 * Логика чистая (без сети), чтобы её можно было проверить тестами.
 */

export type IikoEvent = { date: string; type: string; attrs: Record<string, string> };

/** События журнала, которые нужны для разбора. */
export const AUDIT_EVENT_TYPES = [
  'orderPrechequed',
  'orderCancelPrecheque',
  'deletedPrintedItems',
  'deletedNewItems',
  'orderDeleted',
  'orderReturned',
  'orderPaid',
] as const;

function decode(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Разбор XML журнала. Формат плоский, поэтому без парсера: так в разы быстрее на мегабайтах. */
export function parseEvents(xml: string): IikoEvent[] {
  const out: IikoEvent[] = [];
  for (const chunk of xml.split('<event>').slice(1)) {
    const type = chunk.match(/<type>([^<]+)<\/type>/)?.[1];
    const date = chunk.match(/<date>([^<]+)<\/date>/)?.[1];
    if (!type || !date) continue;
    const attrs: Record<string, string> = {};
    for (const m of chunk.matchAll(/<name>([^<]+)<\/name>\s*<value>([^<]*)<\/value>/g)) attrs[m[1]] = decode(m[2]);
    out.push({ date, type, attrs });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** iiko пишет числа как `146000.000000000`, пустое и `0E-9` — ноль. */
export function num(v: string | undefined): number {
  if (!v) return 0;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

/** Строчка про удаление/возврат внутри заказа. */
export type AuditStep = {
  time: string;
  kind: 'cancel_precheque' | 'deleted_printed' | 'deleted_new' | 'order_deleted' | 'returned';
  sum: number;
  dishes: string;
  reason: string;
  comment: string;
  /** Блюдо списали на склад (продукт ушёл, а деньги — нет; это хотя бы честно). */
  withWriteoff: boolean;
  user: string;
  auth: string;
};

export type Risk = 'high' | 'medium' | 'low';

export type AuditOrder = {
  orderId: string;
  orderNum: string;
  table: string;
  openTime: string;
  waiter: string;
  /** Самая большая сумма, которую гость видел в пречеке. */
  maxPrecheque: number;
  /** Сколько в итоге оплачено (0, если заказ удалён или не закрыт). */
  paid: number;
  paidCash: number;
  payments: string;
  cashier: string;
  /** Насколько итог меньше показанного гостю пречека. */
  loss: number;
  steps: AuditStep[];
  flags: string[];
  risk: Risk;
};

export type EmployeeStat = { name: string; orders: number; high: number; loss: number; deletedSum: number };

export type CashAudit = {
  orders: AuditOrder[];
  byEmployee: EmployeeStat[];
  totals: { orders: number; high: number; loss: number; deletedNoWriteoff: number; cancels: number; returns: number };
};

type Acc = {
  orderId: string;
  orderNum: string;
  table: string;
  openTime: string;
  waiter: string;
  prechequed: number[];
  paid: number;
  paidCash: number;
  payments: string;
  cashier: string;
  steps: AuditStep[];
};

const isNoWriteoff = (s: AuditStep) => !s.withWriteoff;

/**
 * `names` — id сотрудника → ФИО. Не найденный id показываем коротко, а не
 * выкидываем: уволенного в справочнике уже может не быть, а он и интересен.
 */
export function buildCashAudit(events: IikoEvent[], names: Map<string, string>): CashAudit {
  const who = (id: string | undefined) => (id ? names.get(id) || `сотрудник ${id.slice(0, 6)}` : '');
  const orders = new Map<string, Acc>();

  for (const e of events) {
    const a = e.attrs;
    const id = a.orderId;
    if (!id) continue;
    let o = orders.get(id);
    if (!o) {
      o = {
        orderId: id, orderNum: String(num(a.orderNum)), table: String(num(a.tableNum)), openTime: a.openTime || '',
        waiter: who(a.waiter), prechequed: [], paid: 0, paidCash: 0, payments: '', cashier: '', steps: [],
      };
      orders.set(id, o);
    }
    if (a.waiter) o.waiter = who(a.waiter);
    if (a.tableNum) o.table = String(num(a.tableNum));

    const step = (kind: AuditStep['kind'], sum: number): AuditStep => ({
      time: e.date, kind, sum, dishes: a.dishes || '', reason: a.reason || '', comment: a.comment || '',
      withWriteoff: num(a.withWriteoff) > 0 || /со списанием/i.test(a.reason || ''),
      user: who(a.user), auth: who(a.auth),
    });

    switch (e.type) {
      case 'orderPrechequed':
        o.prechequed.push(num(a.prechequeSum) || num(a.orderSumAfterDiscount) || num(a.sum));
        break;
      case 'orderCancelPrecheque':
        o.prechequed.push(num(a.prechequeSum));
        o.steps.push(step('cancel_precheque', num(a.prechequeSum) || num(a.sum)));
        break;
      case 'deletedPrintedItems':
        o.steps.push(step('deleted_printed', num(a.sum)));
        break;
      case 'deletedNewItems':
        o.steps.push(step('deleted_new', num(a.sum)));
        break;
      case 'orderDeleted':
        o.steps.push(step('order_deleted', num(a.sum)));
        break;
      case 'orderReturned':
        o.steps.push(step('returned', num(a.orderSumAfterDiscount) || num(a.sum)));
        break;
      case 'orderPaid':
        o.paid = num(a.orderSumAfterDiscount) || num(a.sum);
        o.paidCash = num(a.sumCash);
        o.payments = a.addedPayments || '';
        o.cashier = who(a.cashier || a.user);
        break;
    }
  }

  const result: AuditOrder[] = [];
  for (const o of orders.values()) {
    const maxPre = o.prechequed.length ? Math.max(...o.prechequed) : 0;
    const cancels = o.steps.filter((s) => s.kind === 'cancel_precheque');
    const delPrinted = o.steps.filter((s) => s.kind === 'deleted_printed');
    const delNew = o.steps.filter((s) => s.kind === 'deleted_new');
    const deleted = o.steps.find((s) => s.kind === 'order_deleted');
    const returned = o.steps.filter((s) => s.kind === 'returned');

    // Удаление «новых» (ещё не напечатанных) блюд до пречека — обычная
    // правка заказа; интересно, только если гость уже видел счёт.
    const delNewAfterPre = cancels.length ? delNew.filter((s) => s.time > cancels[0].time) : [];

    const flags: string[] = [];
    let risk: Risk | null = null;
    const bump = (r: Risk) => {
      const order: Risk[] = ['low', 'medium', 'high'];
      if (!risk || order.indexOf(r) > order.indexOf(risk)) risk = r;
    };

    const closedLower = maxPre > 0 && !deleted && o.paid > 0 && o.paid < maxPre - 1;
    let loss = 0;

    if (deleted && maxPre > 0) {
      flags.push('Заказ удалён после пречека');
      loss = maxPre;
      bump('high');
    }
    // Закрыли ровно на «процент обслуживания» дешевле (у нас 13%) и ничего не
    // удаляли — значит, сняли обслуживание. Бывает по просьбе гостя, но если
    // гость платил по пречеку с обслуживанием, разница уходит в карман.
    const ratio = o.paid > 0 ? maxPre / o.paid : 0;
    const serviceRemoved = closedLower && ratio >= 1.09 && ratio <= 1.16
      && !delPrinted.length && !delNewAfterPre.length;
    if (cancels.length && serviceRemoved) {
      flags.push(`Снято обслуживание после пречека (${Math.round((ratio - 1) * 100)}%)`);
      loss = Math.max(loss, maxPre - o.paid);
      bump(o.paidCash > 0 ? 'medium' : 'low');
    } else if (cancels.length && closedLower) {
      flags.push('Пречек отменён, закрыт на меньшую сумму');
      loss = Math.max(loss, maxPre - o.paid);
      bump(o.paidCash > 0 ? 'high' : 'medium');
    } else if (cancels.length && !deleted) {
      flags.push('Отмена пречека');
      bump('low');
    }
    if (delPrinted.length) {
      const noWo = delPrinted.filter(isNoWriteoff);
      if (noWo.length) {
        flags.push('Удалены приготовленные блюда без списания');
        bump(cancels.length ? 'high' : 'medium');
      } else {
        flags.push('Удалены приготовленные блюда (со списанием)');
        bump('low');
      }
    }
    if (delNewAfterPre.length) {
      flags.push('Удалены блюда после пречека');
      bump('medium');
    }
    if (returned.length) {
      // «95 - новый номер заказа» — iiko сам пишет это, когда чек пересоздали
      // для исправления; голый возврат без перевыставления подозрительнее.
      const reissued = returned.every((s) => /новый номер заказа/i.test(s.comment));
      flags.push(reissued ? 'Возврат с перевыставлением' : 'Возврат чека');
      bump(reissued ? 'low' : 'medium');
      if (!reissued) loss = Math.max(loss, returned.reduce((s, r) => s + r.sum, 0));
    }

    // Пустой заказ, открытый по ошибке и удалённый, — шум.
    if (!flags.length || !risk) continue;

    result.push({
      orderId: o.orderId, orderNum: o.orderNum, table: o.table, openTime: o.openTime, waiter: o.waiter,
      maxPrecheque: maxPre, paid: o.paid, paidCash: o.paidCash, payments: o.payments, cashier: o.cashier,
      loss: Math.round(loss), steps: o.steps, flags, risk,
    });
  }

  const rank: Record<Risk, number> = { high: 0, medium: 1, low: 2 };
  result.sort((a, b) => rank[a.risk] - rank[b.risk] || b.loss - a.loss || b.openTime.localeCompare(a.openTime));

  // Сотрудник — тот, кто нажал кнопку (user), а не авторизовавший: кнопку жмёт
  // кассир, а PIN менеджера часто вводят «на автомате». Авторизовавшего видно в деталях.
  const emp = new Map<string, EmployeeStat>();
  for (const o of result) {
    const actors = new Set(o.steps.filter((s) => s.kind !== 'deleted_new').map((s) => s.user).filter(Boolean));
    for (const name of actors) {
      const e = emp.get(name) || { name, orders: 0, high: 0, loss: 0, deletedSum: 0 };
      e.orders++;
      if (o.risk === 'high') e.high++;
      e.loss += o.loss;
      e.deletedSum += o.steps.filter((s) => s.user === name && (s.kind === 'deleted_printed' || s.kind === 'deleted_new') && isNoWriteoff(s)).reduce((x, s) => x + s.sum, 0);
      emp.set(name, e);
    }
  }
  const byEmployee = [...emp.values()].sort((a, b) => b.high - a.high || b.loss - a.loss || b.orders - a.orders);

  const allSteps = result.flatMap((o) => o.steps);
  return {
    orders: result,
    byEmployee,
    totals: {
      orders: result.length,
      high: result.filter((o) => o.risk === 'high').length,
      loss: result.reduce((s, o) => s + o.loss, 0),
      deletedNoWriteoff: allSteps.filter((s) => (s.kind === 'deleted_printed') && isNoWriteoff(s)).reduce((s, x) => s + x.sum, 0),
      cancels: allSteps.filter((s) => s.kind === 'cancel_precheque').length,
      returns: allSteps.filter((s) => s.kind === 'returned').length,
    },
  };
}
