import { describe, it, expect } from 'vitest';
import { buildCashAudit, parseEvents, type IikoEvent } from './cash-audit';

const names = new Map([['u1', 'Кассир'], ['w1', 'Официант']]);
const ev = (date: string, type: string, attrs: Record<string, string>): IikoEvent =>
  ({ date: `2026-12-05T${date}:00.000+05:00`, type, attrs: { orderId: 'o1', orderNum: '7.000000000', user: 'u1', waiter: 'w1', ...attrs } });

describe('cash audit', () => {
  it('parses iiko events xml', () => {
    const xml = `<eventsList><event><id>1</id><date>2026-12-05T12:00:00+05:00</date><type>orderPaid</type>
      <attribute><name>orderId</name><value>o1</value><type>Guid</type></attribute>
      <attribute><name>comment</name><value>a &amp; b</value><type>String</type></attribute></event></eventsList>`;
    const [e] = parseEvents(xml);
    expect(e.type).toBe('orderPaid');
    expect(e.attrs).toEqual({ orderId: 'o1', comment: 'a & b' });
  });

  it('flags order deleted after precheque as high with full loss', () => {
    const r = buildCashAudit([
      ev('12:00', 'orderPrechequed', { prechequeSum: '519000' }),
      ev('12:10', 'orderCancelPrecheque', { prechequeSum: '519000' }),
      ev('12:11', 'deletedPrintedItems', { sum: '519000', reason: 'Без списания', dishes: '3 x Рибай' }),
      ev('12:12', 'orderDeleted', {}),
    ], names);
    expect(r.orders[0].risk).toBe('high');
    expect(r.orders[0].loss).toBe(519000);
    expect(r.orders[0].flags).toContain('Заказ удалён после пречека');
    expect(r.byEmployee[0]).toMatchObject({ name: 'Кассир', high: 1 });
  });

  it('separates removed 13% service from item removal', () => {
    const r = buildCashAudit([
      ev('12:00', 'orderPrechequed', { prechequeSum: '292670' }),
      ev('12:05', 'orderCancelPrecheque', { prechequeSum: '292670' }),
      ev('12:06', 'orderPaid', { orderSumAfterDiscount: '259000', sumCash: '259000' }),
    ], names);
    expect(r.orders[0].flags[0]).toMatch(/Снято обслуживание/);
    expect(r.orders[0].risk).toBe('medium');
    expect(r.orders[0].loss).toBe(33670);
  });

  it('cash close lower after deleting cooked dishes is high', () => {
    const r = buildCashAudit([
      ev('12:00', 'orderPrechequed', { prechequeSum: '500000' }),
      ev('12:05', 'orderCancelPrecheque', { prechequeSum: '500000' }),
      ev('12:06', 'deletedPrintedItems', { sum: '200000', reason: 'Без списания' }),
      ev('12:07', 'orderPaid', { orderSumAfterDiscount: '300000', sumCash: '300000' }),
    ], names);
    expect(r.orders[0].risk).toBe('high');
    expect(r.orders[0].loss).toBe(200000);
  });

  it('ignores empty deleted orders', () => {
    const r = buildCashAudit([ev('12:00', 'orderDeleted', { orderId: 'empty' })], names);
    expect(r.orders).toHaveLength(0);
  });

  const paid = (t: string, id: string, n: string, pays: string, sum: string) =>
    ev(t, 'orderPaid', { orderId: id, orderNum: n, session: '230', addedPayments: pays, orderSumAfterDiscount: sum });
  const ret = (t: string, comment: string) =>
    ev(t, 'orderReturned', { orderId: 'p1', orderNum: '36', session: '230', orderSumAfterDiscount: '441830', comment });

  it('same sum with only payment method changed is low (just a note)', () => {
    const r = buildCashAudit([
      paid('15:45', 'p1', '36', 'Наличные-: 441 830 uzs', '441830'),
      ret('23:18', '111 - новый номер заказа.'),
      paid('23:19', 'p2', '111', 'Humo: 340 000 uzs; Наличные-: 101 830 uzs', '441830'),
    ], names);
    const x = r.returns[0];
    expect(x).toMatchObject({ newNum: '111', newSum: 441830, cashToCard: 340000, loss: 0, risk: 'low' });
    expect(x.flags[0]).toBe('Сумма та же, сменили оплату');
    expect(x.hoursAfterPay).toBeGreaterThan(7);
    expect(r.totals.cashToCard).toBe(340000);
  });

  it('reissued cheaper is high and shows what disappeared', () => {
    const r = buildCashAudit([
      paid('12:00', 'p1', '36', 'Наличные-: 441 830 uzs', '441830'),
      { ...ret('12:30', '111 - новый номер заказа.'), attrs: { ...ret('12:30', '').attrs, comment: '111 - новый номер заказа.', dishes: 'Рибай × 2; Чай' } },
      { ...paid('12:31', 'p2', '111', 'Наличные-: 300 000 uzs', '300000'), attrs: { ...paid('12:31', 'p2', '111', 'Наличные-: 300 000 uzs', '300000').attrs, dishes: 'Рибай; Чай' } },
    ], names);
    expect(r.returns[0]).toMatchObject({ risk: 'high', loss: 141830 });
    expect(r.returns[0].flags).toContain('Пропало из чека: рибай');
  });

  it('return without reissue loses the whole sum; plain reissue is low', () => {
    const lost = buildCashAudit([paid('12:00', 'p1', '36', 'Наличные: 441 830 uzs', '441830'), ret('12:30', '')], names);
    expect(lost.returns[0]).toMatchObject({ loss: 441830, risk: 'high' });
    const same = buildCashAudit([
      paid('12:00', 'p1', '36', 'Uzcard: 441 830 uzs', '441830'),
      ret('12:05', '111 - новый номер заказа.'),
      paid('12:06', 'p2', '111', 'Uzcard: 441 830 uzs', '441830'),
    ], names);
    expect(same.returns[0]).toMatchObject({ risk: 'low', loss: 0 });
  });
});
