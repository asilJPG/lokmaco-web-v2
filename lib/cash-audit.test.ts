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

  it('ignores empty deleted orders and treats reissued returns as low', () => {
    const r = buildCashAudit([
      ev('12:00', 'orderDeleted', { orderId: 'empty' }),
      ev('13:00', 'orderReturned', { orderId: 'o2', sum: '100000', comment: '95 - новый номер заказа.' }),
    ], names);
    expect(r.orders).toHaveLength(1);
    expect(r.orders[0]).toMatchObject({ orderId: 'o2', risk: 'low', loss: 0 });
  });
});
