/**
 * Контроль основного склада: что пришло по накладным iiko и что с него ушло
 * перемещениями. Чистая логика без сети — данные подставляет
 * `transfer-control-server.ts`.
 *
 * Идея: товар, который приходит на основной склад, дальше должен уйти туда, где
 * его используют (кухня, бар, заготовочный). Если пришло, а не ушло, — забыли
 * переместить. Если ушло больше, чем пришло, — переместили «по остатку», а не
 * по тому, что нужно отделам.
 */

export type Moved = { qty: number; to: Record<string, number> };

export type RowStatus = 'not_moved' | 'partial' | 'waiting' | 'ok' | 'over';

export type ControlRow = {
  product_id: string;
  name: string;
  unit: string;
  arrived: number;
  moved: number;
  /** Перемещение создано, но получатель его ещё не принял — в iiko его пока нет. */
  pending: number;
  /** Пришло минус ушло, не меньше нуля: сколько «зависло» с прихода. */
  left: number;
  /** Остаток основного склада сейчас. */
  balance: number | null;
  status: RowStatus;
  to: Record<string, number>;
};

export type ProductInfo = { name: string; unit: string };

const EPS = 0.0005;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function statusOf(arrived: number, moved: number, pending = 0): RowStatus {
  if (moved > arrived + EPS) return 'over';
  if (arrived - moved <= EPS) return 'ok';
  // Не принятое получателем тоже считаем сделанным: кладовщик своё сделал.
  if (arrived - moved - pending <= EPS) return 'waiting';
  if (moved + pending <= EPS) return 'not_moved';
  return 'partial';
}

export function buildControlRows(
  arrived: Map<string, number>,
  moved: Map<string, Moved>,
  pending: Map<string, Moved>,
  balances: Map<string, number> | null,
  info: (id: string) => ProductInfo,
): { arrivedRows: ControlRow[]; movedWithoutArrival: ControlRow[] } {
  const arrivedRows: ControlRow[] = [];
  for (const [id, qty] of arrived) {
    if (qty <= EPS) continue;
    const m = moved.get(id);
    const movedQty = m ? m.qty : 0;
    const pend = pending.get(id);
    const pendQty = pend ? pend.qty : 0;
    const { name, unit } = info(id);
    arrivedRows.push({
      product_id: id, name, unit,
      arrived: r3(qty),
      moved: r3(movedQty),
      pending: r3(pendQty),
      left: r3(Math.max(0, qty - movedQty - pendQty)),
      balance: balances ? r3(balances.get(id) ?? 0) : null,
      status: statusOf(qty, movedQty, pendQty),
      to: { ...(m ? m.to : {}), ...Object.fromEntries(Object.entries(pend ? pend.to : {}).map(([k, v]) => [`${k} (ждёт)`, v])) },
    });
  }
  // Сначала то, что вообще не ушло и больше всего по количеству.
  const rank: Record<RowStatus, number> = { not_moved: 0, partial: 1, waiting: 2, over: 3, ok: 4 };
  arrivedRows.sort((a, b) => rank[a.status] - rank[b.status] || b.left - a.left || a.name.localeCompare(b.name, 'ru'));

  const movedWithoutArrival: ControlRow[] = [];
  for (const [id, m] of moved) {
    if ((arrived.get(id) ?? 0) > EPS || m.qty <= EPS) continue;
    const { name, unit } = info(id);
    movedWithoutArrival.push({
      product_id: id, name, unit,
      arrived: 0, moved: r3(m.qty), pending: 0, left: 0,
      balance: balances ? r3(balances.get(id) ?? 0) : null,
      status: 'over', to: m.to,
    });
  }
  movedWithoutArrival.sort((a, b) => b.moved - a.moved);
  return { arrivedRows, movedWithoutArrival };
}

/** Совпадает ли склад документа с основным: iikoWeb отдаёт то id, то название. */
export function sameStore(value: unknown, store: { id: string; name: string }): boolean {
  if (typeof value !== 'string' || !value) return false;
  const v = value.trim().toLowerCase();
  return v === store.id.toLowerCase() || v === store.name.trim().toLowerCase();
}

/** Ищем основной склад по названию: «Основной склад». */
export function findMainStore(stores: { id: string; name: string }[]): { id: string; name: string } | null {
  return stores.find((s) => s.name.trim().toLowerCase() === 'основной склад')
    || stores.find((s) => s.name.toLowerCase().includes('основной'))
    || null;
}
