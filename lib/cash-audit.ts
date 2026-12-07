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
  'orderPaidNoCash',
  'orderMoved',
  'serviceChequeForDishesPrinted',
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
  kind: 'cancel_precheque' | 'deleted_printed' | 'deleted_new' | 'order_deleted' | 'returned' | 'moved';
  sum: number;
  dishes: string;
  reason: string;
  comment: string;
  /** Блюдо списали на склад (продукт ушёл, а деньги — нет; это хотя бы честно). */
  withWriteoff: boolean;
  user: string;
  auth: string;
  /**
   * Когда это случилось в жизни заказа: до пречека / после отмены пречека
   * (гость уже видел счёт) / после оплаты; для блюд — было ли оно уже на кухне.
   */
  stage: string;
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
  /** Что случилось — одним абзацем простыми словами, для руководителя. */
  story: string;
};

export type EmployeeStat = { name: string; orders: number; high: number; loss: number; deletedSum: number };

/** Тип оплаты из справочника iiko: наличные ли и пробивается ли фискальный чек. */
export type PayTypeInfo = { cash: boolean; fiscal: boolean };

export type Payment = { type: string; amount: number };

/** Оплаченный чек, по которому потом сделали возврат. */
export type ReturnRow = {
  orderId: string;
  orderNum: string;
  table: string;
  waiter: string;
  user: string;
  paidAt: string;
  returnedAt: string;
  /** Сколько часов прошло от оплаты до возврата. */
  hoursAfterPay: number;
  sum: number;
  before: Payment[];
  /** Новый номер чека, под которым заказ пробили заново (iiko пишет его в комментарий). */
  newNum: string;
  newPaidAt: string;
  newSum: number;
  after: Payment[];
  /** Сколько ушло из наличных в безнал при перевыставлении. */
  cashToCard: number;
  /** Сколько ушло из фискальных наличных в нефискальные (и наоборот — с минусом). */
  fiscalToNon: number;
  loss: number;
  dishes: string;
  comment: string;
  flags: string[];
  risk: Risk;
  story: string;
};

export type CashAudit = {
  orders: AuditOrder[];
  returns: ReturnRow[];
  byEmployee: EmployeeStat[];
  totals: {
    orders: number; high: number; loss: number; deletedNoWriteoff: number; cancels: number;
    returns: number; returnsHigh: number; returnLoss: number; cashToCard: number;
  };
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
  preTimes: string[];
  paidTime: string;
  /** Что официант писал в заказе на кухню (там бывает «с собой» / «saboy»). */
  kitchenText: string;
};

const isNoWriteoff = (s: AuditStep) => !s.withWriteoff;

const money = (n: number) => Math.round(n).toLocaleString('ru-RU');
const hhmm = (iso: string) => iso.slice(11, 16);
const payText = (p: Payment[]) => p.map((x) => `${x.type.replace(/-$/, ' (без чека)')} ${money(x.amount)}`).join(' + ');

/**
 * Пересказ заказа простыми словами: что увидел гость, что сделал кассир и
 * сколько в итоге пришло в кассу. Удаления до выдачи счёта не пересказываем —
 * это обычная правка заказа.
 */
function orderStory(o: Acc, maxPre: number, deleted: boolean, loss: number): string {
  const out: string[] = [];
  const firstPre = o.preTimes[0];
  if (maxPre) out.push(`В ${hhmm(firstPre || o.openTime)} гостю выдали счёт на ${money(maxPre)}.`);
  const relevant = o.steps.filter((x) => (firstPre ? x.time >= firstPre : x.kind !== 'deleted_new'));
  for (const x of relevant) {
    const by = x.user ? ` ${x.user}` : '';
    const pin = x.auth && x.auth !== x.user ? ` (подтвердил PIN ${x.auth})` : '';
    const why = x.comment ? `, причина «${x.comment}»` : '';
    switch (x.kind) {
      case 'cancel_precheque': out.push(`В ${hhmm(x.time)} кассир${by} отменил этот счёт${pin}.`); break;
      case 'moved': {
        const to = Number(x.comment.split('→').pop());
        out.push(`Перенёс заказ: ${x.comment}${to >= 200 ? ' (стол «с собой» — обслуживание 13% снялось)' : ''}.`);
        break;
      }
      case 'deleted_printed':
        out.push(`Удалил уже приготовленное «${x.dishes}» на ${money(x.sum)}${why}${x.withWriteoff ? ', продукт списан' : ', продукт не списан'}.`);
        break;
      case 'deleted_new': if (x.sum > 0) out.push(`Убрал из заказа «${x.dishes}» на ${money(x.sum)}${why}.`); break;
      case 'order_deleted': out.push('Удалил заказ целиком.'); break;
    }
  }
  if (o.paid) out.push(`Заказ закрыли на ${money(o.paid)}${o.paidCash >= o.paid ? ' наличными' : o.paidCash > 0 ? `, из них наличными ${money(o.paidCash)}` : ''}.`);
  else if (deleted) out.push('Денег в кассу по этому заказу не поступило.');
  if (loss > 0) out.push(`Разница со счётом гостя — ${money(loss)}.`);
  return out.join(' ');
}

function returnStory(r: {
  orderNum: string; user: string; paidAt: string; returnedAt: string; sum: number; before: Payment[];
  newNum: string; next: boolean; newSum: number; after: Payment[]; removed: string; hours: number;
}): string {
  const out: string[] = [];
  out.push(r.paidAt
    ? `Чек №${r.orderNum} оплатили в ${hhmm(r.paidAt)}: ${payText(r.before) || money(r.sum)}.`
    : `Чек №${r.orderNum} на ${money(r.sum)} был оплачен раньше периода.`);
  out.push(`В ${hhmm(r.returnedAt)}${r.hours >= 1 ? ` (через ${Math.round(r.hours)} ч)` : ''} кассир ${r.user} сделал возврат`);
  if (!r.newNum) out[out.length - 1] += ` и заново не пробил — ${money(r.sum)} ушли из кассы.`;
  else if (!r.next) out[out.length - 1] += ` и создал новый чек №${r.newNum}, но его так и не оплатили — ${money(r.sum)} ушли из кассы.`;
  else {
    out[out.length - 1] += ` и пробил заново как №${r.newNum}: ${payText(r.after) || money(r.newSum)}.`;
    if (r.newSum < r.sum - 1) out.push(`Новый чек дешевле на ${money(r.sum - r.newSum)}${r.removed ? `, пропало: ${r.removed}` : ''}.`);
    else if (r.newSum > r.sum + 1) out.push(`Сумма стала больше на ${money(r.newSum - r.sum)}${r.removed ? ` (убрали «${r.removed}», добавили другое)` : ''}.`);
    else out.push(r.removed ? `Сумма та же, но убрали «${r.removed}».` : 'Сумма та же — поменяли только способ оплаты.');
  }
  return out.join(' ');
}

function stageOf(st: AuditStep, o: Acc): string {
  const t = st.time;
  const lastPre = o.preTimes.filter((x) => x < t).sort().pop();
  const lastCancel = o.steps.filter((x) => x.kind === 'cancel_precheque' && x.time < t).map((x) => x.time).sort().pop();
  let phase: string;
  if (st.kind === 'cancel_precheque') phase = 'после пречека: гость видел счёт';
  else if (st.kind === 'moved') phase = lastCancel ? 'после отмены пречека' : 'перенос стола';
  else if (o.paidTime && t > o.paidTime) phase = 'после оплаты';
  else if (!lastPre) phase = 'до пречека';
  else if (lastCancel && lastCancel >= lastPre) phase = 'после отмены пречека: гость видел счёт';
  else phase = 'после пречека';
  if (st.kind === 'deleted_printed') return `${phase} · блюдо уже ушло на кухню`;
  if (st.kind === 'deleted_new') return `${phase} · на кухню не отправлялось`;
  return phase;
}

/**
 * `names` — id сотрудника → ФИО. Не найденный id показываем коротко, а не
 * выкидываем: уволенного в справочнике уже может не быть, а он и интересен.
 */
export function buildCashAudit(
  events: IikoEvent[],
  names: Map<string, string>,
  payTypes: Map<string, PayTypeInfo> = new Map(),
): CashAudit {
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
        waiter: who(a.waiter), prechequed: [], paid: 0, paidCash: 0, payments: '', cashier: '', steps: [], preTimes: [], paidTime: '', kitchenText: '',
      };
      orders.set(id, o);
    }
    if (a.waiter) o.waiter = who(a.waiter);
    const prevTable = o.table;
    if (a.tableNum) o.table = String(num(a.tableNum));

    const step = (kind: AuditStep['kind'], sum: number): AuditStep => ({
      time: e.date, kind, sum, dishes: a.dishes || '', reason: a.reason || '', comment: a.comment || '',
      withWriteoff: num(a.withWriteoff) > 0 || /со списанием/i.test(a.reason || ''),
      user: who(a.user), auth: who(a.auth), stage: '',
    });

    switch (e.type) {
      case 'orderPrechequed':
        o.preTimes.push(e.date);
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
      case 'orderMoved': {
        const st = step('moved', 0);
        st.dishes = '';
        st.comment = `стол ${prevTable} → ${o.table}`;
        o.steps.push(st);
        break;
      }
      case 'serviceChequeForDishesPrinted':
        o.kitchenText += ` ${a.dishes || ''}`;
        break;
      case 'orderPaid':
        o.paid = num(a.orderSumAfterDiscount) || num(a.sum);
        o.paidCash = num(a.sumCash);
        o.payments = a.addedPayments || '';
        o.cashier = who(a.cashier || a.user);
        o.paidTime = e.date;
        break;
    }
  }

  const result: AuditOrder[] = [];
  for (const o of orders.values()) {
    for (const st of o.steps) st.stage = stageOf(st, o);
    const maxPre = o.prechequed.length ? Math.max(...o.prechequed) : 0;
    const cancels = o.steps.filter((s) => s.kind === 'cancel_precheque');
    const delPrinted = o.steps.filter((s) => s.kind === 'deleted_printed');
    const delNew = o.steps.filter((s) => s.kind === 'deleted_new');
    const deleted = o.steps.find((s) => s.kind === 'order_deleted');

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
    // Удаления до выдачи счёта на итог против пречека не влияют — смотрим
    // только то, что убрали после того, как гость увидел сумму.
    const firstPreT = o.preTimes[0] || '';
    const removedAfterPre = [...delPrinted, ...delNew].some((x) => x.sum > 0 && firstPreT && x.time >= firstPreT);
    const serviceRemoved = closedLower && ratio >= 1.09 && ratio <= 1.16 && !removedAfterPre;
    if (cancels.length && serviceRemoved) {
      // Обслуживание в iiko привязано к столу: перенос на стол «с собой»
      // снимает 13% сам. Честный случай — гость берёт навынос и платит сразу;
      // кража — гость в зале заплатил по первому пречеку, а заказ потом
      // перенесли и разницу забрали. Отличаем по пометке «с собой» на кухне и
      // по тому, сколько гость сидел со счётом до отмены.
      const firstPre = o.preTimes[0];
      const waitMin = firstPre ? (Date.parse(cancels[0].time) - Date.parse(firstPre)) / 60_000 : 0;
      const move = o.steps.find((x) => x.kind === 'moved' && x.time >= cancels[0].time);
      const takeaway = /sabo[iy]|с\s*собой|собой|навынос|take\s*away/i.test(o.kitchenText);
      const pct = Math.round((ratio - 1) * 100);
      flags.push(move ? `Снято обслуживание ${pct}%: ${move.comment}` : `Снято обслуживание после пречека (${pct}%)`);
      if (takeaway) flags.push('в заказе на кухню «с собой»');
      if (waitMin >= 1) flags.push(`счёт висел ${Math.round(waitMin)} мин`);
      loss = Math.max(loss, maxPre - o.paid);
      bump(!takeaway && o.paidCash > 0 && waitMin >= 3 ? 'medium' : 'low');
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
        // Высокий — только если гость видел счёт и итог стал меньше; если сумма
        // та же (блюдо заменили), это просто отказ.
        bump(cancels.length && maxPre - o.paid > 1 && !deleted && noWo.some((x) => firstPreT && x.time >= firstPreT) ? 'high' : 'medium');
      } else {
        flags.push('Удалены приготовленные блюда (со списанием)');
        bump('low');
      }
    }
    if (delNewAfterPre.length) {
      flags.push('Удалены блюда после пречека');
      bump('medium');
    }
    // Возвраты оплаченных чеков разбираются отдельно (buildReturns): там
    // важна не сумма пречека, а куда делись деньги при перевыставлении.

    // Пустой заказ, открытый по ошибке и удалённый, — шум.
    if (!flags.length || !risk) continue;

    result.push({
      orderId: o.orderId, orderNum: o.orderNum, table: o.table, openTime: o.openTime, waiter: o.waiter,
      maxPrecheque: maxPre, paid: o.paid, paidCash: o.paidCash, payments: o.payments, cashier: o.cashier,
      loss: Math.round(loss), steps: o.steps, flags, risk,
      story: orderStory(o, maxPre, !!deleted, Math.round(loss)),
    });
  }

  const rank: Record<Risk, number> = { high: 0, medium: 1, low: 2 };
  result.sort((a, b) => rank[a.risk] - rank[b.risk] || b.loss - a.loss || b.openTime.localeCompare(a.openTime));

  // Сотрудник — тот, кто нажал кнопку (user), а не авторизовавший: кнопку жмёт
  // кассир, а PIN менеджера часто вводят «на автомате». Авторизовавшего видно в деталях.
  const emp = new Map<string, EmployeeStat>();
  for (const o of result) {
    const actors = new Set(o.steps.filter((s) => s.kind !== 'deleted_new' && s.kind !== 'moved').map((s) => s.user).filter(Boolean));
    for (const name of actors) {
      const e = emp.get(name) || { name, orders: 0, high: 0, loss: 0, deletedSum: 0 };
      e.orders++;
      if (o.risk === 'high') e.high++;
      e.loss += o.loss;
      e.deletedSum += o.steps.filter((s) => s.user === name && (s.kind === 'deleted_printed' || s.kind === 'deleted_new') && isNoWriteoff(s)).reduce((x, s) => x + s.sum, 0);
      emp.set(name, e);
    }
  }
  const returns = buildReturns(events, names, payTypes);
  for (const r of returns) {
    if (!r.user || r.risk === 'low') continue;
    const e = emp.get(r.user) || { name: r.user, orders: 0, high: 0, loss: 0, deletedSum: 0 };
    e.orders++;
    if (r.risk === 'high') e.high++;
    e.loss += r.loss;
    emp.set(r.user, e);
  }
  const byEmployee = [...emp.values()].sort((a, b) => b.high - a.high || b.loss - a.loss || b.orders - a.orders);

  const allSteps = result.flatMap((o) => o.steps);
  return {
    orders: result,
    returns,
    byEmployee,
    totals: {
      orders: result.length,
      high: result.filter((o) => o.risk === 'high').length,
      loss: result.reduce((s, o) => s + o.loss, 0),
      deletedNoWriteoff: allSteps.filter((s) => (s.kind === 'deleted_printed') && isNoWriteoff(s)).reduce((s, x) => s + x.sum, 0),
      cancels: allSteps.filter((s) => s.kind === 'cancel_precheque').length,
      returns: returns.length,
      returnsHigh: returns.filter((r) => r.risk === 'high').length,
      returnLoss: returns.reduce((s, r) => s + r.loss, 0),
      cashToCard: returns.reduce((s, r) => s + Math.max(0, r.cashToCard), 0),
    },
  };
}

/** «Uzcard: 300 000 uzs; Наличные-: 10 750 uzs» → [{Uzcard, 300000}, {Наличные-, 10750}]. */
export function parsePayments(s: string): Payment[] {
  const out: Payment[] = [];
  for (const part of (s || '').split(';')) {
    const i = part.lastIndexOf(':');
    if (i < 0) continue;
    const type = part.slice(0, i).trim();
    const amount = Number(part.slice(i + 1).replace(/[^\d.,]/g, '').replace(',', '.'));
    if (type && Number.isFinite(amount)) out.push({ type, amount });
  }
  return out;
}

/**
 * Если справочника нет — угадываем по названию: «Наличные…» — наличные,
 * минус в конце (у нас «Наличные-») — без фискального чека.
 */
function payInfo(type: string, payTypes: Map<string, PayTypeInfo>): PayTypeInfo {
  return payTypes.get(type) || { cash: /налич/i.test(type), fiscal: !/-\s*$/.test(type) };
}

function split(p: Payment[], payTypes: Map<string, PayTypeInfo>) {
  let cash = 0, card = 0, fiscalCash = 0, nonFiscalCash = 0;
  for (const x of p) {
    const i = payInfo(x.type, payTypes);
    if (i.cash) {
      cash += x.amount;
      if (i.fiscal) fiscalCash += x.amount; else nonFiscalCash += x.amount;
    } else card += x.amount;
  }
  return { cash, card, fiscalCash, nonFiscalCash };
}

/** «Чай × 2; Локма (Шоколад ×1)» → Map{чай: 2, локма: 1} — модификаторы в скобках не считаем. */
function dishCounts(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let part of s.split(';')) {
    part = part.replace(/\([^)]*\)/g, '').trim();
    if (!part) continue;
    let qty = 1;
    const tail = part.match(/\s*[×x]\s*(\d+(?:[.,]\d+)?)\s*$/i);
    const head = part.match(/^(\d+(?:[.,]\d+)?)\s*[×x]\s*/i);
    if (tail) { qty = Number(tail[1].replace(',', '.')); part = part.slice(0, tail.index); }
    else if (head) { qty = Number(head[1].replace(',', '.')); part = part.slice(head[0].length); }
    const k = part.trim().toLowerCase();
    m.set(k, (m.get(k) || 0) + qty);
  }
  return m;
}

/** Что было в старом чеке и нет (или меньше) в новом. */
export function diffDishes(before: string, after: string): string[] {
  const a = dishCounts(before), b = dishCounts(after);
  const out: string[] = [];
  for (const [k, q] of a) {
    const left = q - (b.get(k) || 0);
    if (left > 0) out.push(left === 1 ? k : `${k} × ${left}`);
  }
  return out;
}

const hoursBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 3_600_000;

/**
 * Оплачено → возврат → (перевыставлено?).
 *
 * iiko при возврате с перевыставлением пишет в комментарий «95 - новый номер
 * заказа.» — по номеру и смене находим новый чек и его оплату. Смотрим, куда
 * делись деньги:
 *  - не перевыставили или новый не оплачен — вся сумма вышла из кассы;
 *  - перевыставили дешевле — разница;
 *  - наличные стали картой — из ящика можно забрать наличные, а «карту»
 *    банк не подтвердит (сверять с выпиской терминала);
 *  - фискальные наличные стали нефискальными — уход от чека.
 */
export function buildReturns(events: IikoEvent[], names: Map<string, string>, payTypes: Map<string, PayTypeInfo>): ReturnRow[] {
  const who = (id: string | undefined) => (id ? names.get(id) || `сотрудник ${id.slice(0, 6)}` : '');
  const paidById = new Map<string, IikoEvent>();
  const paidByNum = new Map<string, IikoEvent[]>();
  for (const e of events) {
    if (e.type !== 'orderPaid' && e.type !== 'orderPaidNoCash') continue;
    paidById.set(e.attrs.orderId, e);
    const k = `${num(e.attrs.session)}:${num(e.attrs.orderNum)}`;
    const list = paidByNum.get(k) || [];
    list.push(e);
    paidByNum.set(k, list);
  }

  const rows: ReturnRow[] = [];
  for (const r of events) {
    if (r.type !== 'orderReturned') continue;
    const a = r.attrs;
    const orig = paidById.get(a.orderId);
    const sum = num(a.orderSumAfterDiscount) || num(a.sum);
    const before = orig ? parsePayments(orig.attrs.addedPayments) : [];
    const newNum = a.comment?.match(/(\d+)\s*-\s*новый номер/i)?.[1] || '';
    const next = newNum
      ? (paidByNum.get(`${num(a.session)}:${newNum}`) || []).find((e) => e.date >= r.date)
      : undefined;
    const after = next ? parsePayments(next.attrs.addedPayments) : [];
    const newSum = next ? num(next.attrs.orderSumAfterDiscount) || num(next.attrs.sum) : 0;

    const b = split(before, payTypes);
    const c = split(after, payTypes);
    const cashToCard = next ? Math.round(b.cash - c.cash) : 0;
    const fiscalToNon = next ? Math.round(c.nonFiscalCash - b.nonFiscalCash) : 0;
    const hours = orig ? hoursBetween(orig.date, r.date) : 0;

    // Что удалили/отменили в новом чеке до его оплаты.
    const newId = next?.attrs.orderId;
    const removedInNew = newId
      ? events.filter((e) => e.attrs.orderId === newId && e.date >= r.date
          && (e.type === 'deletedPrintedItems' || e.type === 'deletedNewItems'))
      : [];
    const removedDishes = diffDishes(a.dishes || '', next?.attrs.dishes || '');

    // Риск — только когда из кассы реально ушли деньги: чек не перевыставили,
    // не оплатили, оплатили дешевле или что-то из него удалили. Смена способа
    // оплаты при той же сумме — не кража, это просто пометка.
    const flags: string[] = [];
    let risk: Risk = 'low';
    let loss = 0;
    if (!newNum) {
      flags.push('Возврат без перевыставления');
      loss = sum;
      risk = b.cash > 0 ? 'high' : 'medium';
    } else if (!next) {
      flags.push(`Перевыставлен №${newNum}, но не оплачен`);
      loss = sum;
      risk = b.cash > 0 ? 'high' : 'medium';
    } else if (newSum < sum - 1) {
      flags.push(`Перевыставлен дешевле на ${Math.round(sum - newSum).toLocaleString('ru-RU')}`);
      loss = sum - newSum;
      risk = 'high';
    }
    if (removedInNew.length) {
      const what = removedInNew.map((e) => e.attrs.dishes).filter(Boolean).join('; ');
      flags.push(`В новом чеке удалили: ${what || removedInNew.length + ' поз.'}`);
      if (risk === 'low') risk = 'medium';
    } else if (removedDishes.length && newSum < sum - 1) {
      flags.push(`Пропало из чека: ${removedDishes.join('; ')}`);
    }

    // Справочно, на риск не влияет.
    const info: string[] = [];
    if (cashToCard > 1) info.push(`наличные → безнал ${Math.round(cashToCard).toLocaleString('ru-RU')}`);
    else if (cashToCard < -1) info.push('безнал → наличные');
    if (fiscalToNon > 1) info.push('фискальные → без чека');
    else if (fiscalToNon < -1) info.push('без чека → фискальные');
    if (hours >= 1) info.push(`через ${Math.round(hours)} ч после оплаты`);
    if (!flags.length) flags.push(info.length ? 'Сумма та же, сменили оплату' : 'Перевыставлен без изменений');
    if (info.length) flags.push(info.join(', '));

    rows.push({
      orderId: a.orderId, orderNum: String(num(a.orderNum)), table: String(num(a.tableNum)),
      waiter: who(a.waiter), user: who(a.user),
      paidAt: orig?.date || '', returnedAt: r.date, hoursAfterPay: Math.round(hours * 10) / 10,
      sum, before, newNum, newPaidAt: next?.date || '', newSum, after,
      cashToCard, fiscalToNon, loss: Math.round(loss), dishes: a.dishes || '', comment: a.comment || '', flags, risk,
      story: returnStory({ orderNum: String(num(a.orderNum)), user: who(a.user), paidAt: orig?.date || '', returnedAt: r.date, sum, before, newNum, next: !!next, newSum, after, removed: removedInNew.map((e) => e.attrs.dishes).filter(Boolean).join('; ') || removedDishes.join('; '), hours }),
    });
  }
  const rank: Record<Risk, number> = { high: 0, medium: 1, low: 2 };
  return rows.sort((x, y) => rank[x.risk] - rank[y.risk] || (y.loss + Math.abs(y.cashToCard)) - (x.loss + Math.abs(x.cashToCard)) || y.returnedAt.localeCompare(x.returnedAt));
}
