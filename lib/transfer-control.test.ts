import { describe, expect, it } from 'vitest';
import { buildControlRows, findMainStore, sameStore, statusOf, type Moved } from './transfer-control';

const info = (id: string) => ({ name: id, unit: 'кг' });

describe('transfer-control', () => {
  it('статус: не ушло, частично, ок, больше прихода', () => {
    expect(statusOf(10, 0)).toBe('not_moved');
    expect(statusOf(10, 4)).toBe('partial');
    expect(statusOf(10, 10)).toBe('ok');
    expect(statusOf(10, 12)).toBe('over');
    expect(statusOf(10, 0, 10)).toBe('waiting');
    expect(statusOf(10, 4, 3)).toBe('partial');
  });

  it('считает зависшее и ставит «не ушло» наверх', () => {
    const { arrivedRows } = buildControlRows(
      new Map([['a', 10], ['b', 5], ['c', 3]]),
      new Map<string, Moved>([['a', { qty: 10, to: { Кухня: 10 } }], ['c', { qty: 1, to: { Бар: 1 } }]]),
      new Map(),
      new Map([['b', 5]]),
      info,
    );
    expect(arrivedRows.map((r) => [r.product_id, r.status, r.left])).toEqual([
      ['b', 'not_moved', 5], ['c', 'partial', 2], ['a', 'ok', 0],
    ]);
    expect(arrivedRows[0].balance).toBe(5);
  });

  it('перемещение без прихода — отдельно', () => {
    const { arrivedRows, movedWithoutArrival } = buildControlRows(
      new Map(), new Map([['x', { qty: 4, to: { Бар: 4 } }]]), new Map(), null, info,
    );
    expect(arrivedRows).toEqual([]);
    expect(movedWithoutArrival).toHaveLength(1);
    expect(movedWithoutArrival[0].balance).toBeNull();
  });

  it('склад находит и по id, и по названию', () => {
    const store = { id: 'ABC', name: 'Основной склад' };
    expect(sameStore('abc', store)).toBe(true);
    expect(sameStore(' основной склад ', store)).toBe(true);
    expect(sameStore('other', store)).toBe(false);
    expect(findMainStore([{ id: '1', name: 'Бар' }, store])).toEqual(store);
  });
});
