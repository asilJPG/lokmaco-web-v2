import { describe, test, expect } from 'vitest';
import { applyOps, buildInventoryXml, normQty, parseOps, parseValidation, summarize, type InvItem } from './inventory';

const T1 = '2026-11-15T10:00:00.000Z';
const T2 = '2026-11-15T11:00:00.000Z';

function item(id: string, quantity: number | null = null, locked = false): InvItem {
  return { product_id: id, product_name: `Товар ${id}`, unit: 'кг', quantity, locked, history: [] };
}

describe('normQty', () => {
  test('запятая, округление до граммов', () => {
    expect(normQty('1,2345')).toBe(1.235);
    expect(normQty(0)).toBe(0);
  });
  test('пусто, мусор и минус → null', () => {
    expect(normQty('')).toBeNull();
    expect(normQty('abc')).toBeNull();
    expect(normQty(-1)).toBeNull();
  });
});

describe('applyOps', () => {
  test('добавление — без дублей, количество пустое', () => {
    const add = { op: 'add' as const, product_id: 'a', product_name: 'Лимон', unit: 'кг' };
    const out = applyOps([], [add, add], 'Али', T1);
    expect(out).toHaveLength(1);
    expect(out[0].quantity).toBeNull();
  });

  test('новый товар встаёт наверх, правки соседних строк не ломаются', () => {
    const add = (id: string) => ({ op: 'add' as const, product_id: id, product_name: `Товар ${id}`, unit: 'кг' });
    const out = applyOps([item('a'), item('b')], [add('c'), { op: 'qty', product_id: 'b', quantity: 5 }, add('d'), { op: 'lock', product_id: 'a', quantity: 2 }], 'Али', T1);
    expect(out.map((i) => i.product_id)).toEqual(['d', 'c', 'a', 'b']);
    expect(out.find((i) => i.product_id === 'b')?.quantity).toBe(5);
    expect(out.find((i) => i.product_id === 'a')).toMatchObject({ quantity: 2, locked: true });
  });

  test('только что добавленную строку можно сразу править в той же пачке', () => {
    const out = applyOps([item('a')], [
      { op: 'add', product_id: 'n', product_name: 'Новый', unit: 'шт' },
      { op: 'qty', product_id: 'n', quantity: 3 },
    ], 'Али', T1);
    expect(out[0]).toMatchObject({ product_id: 'n', quantity: 3 });
  });

  test('фиксация пишет историю, зафиксированную строку не изменить и не удалить', () => {
    let items = applyOps([item('a')], [{ op: 'lock', product_id: 'a', quantity: 44 }], 'Али', T1);
    expect(items[0]).toMatchObject({ quantity: 44, locked: true, history: [{ qty: 44, at: T1, by: 'Али' }] });

    items = applyOps(items, [{ op: 'qty', product_id: 'a', quantity: 1 }, { op: 'remove', product_id: 'a' }], 'Вали', T2);
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(44);
  });

  test('сняли, поменяли, зафиксировали снова — в истории «было → стало»', () => {
    let items = applyOps([item('a')], [{ op: 'lock', product_id: 'a', quantity: 44 }], 'Али', T1);
    items = applyOps(items, [{ op: 'unlock', product_id: 'a' }, { op: 'lock', product_id: 'a', quantity: 47 }], 'Вали', T2);
    expect(items[0].history).toEqual([
      { qty: 44, at: T1, by: 'Али' },
      { qty: 47, at: T2, by: 'Вали' },
    ]);
  });

  test('повторная фиксация того же количества историю не раздувает', () => {
    let items = applyOps([item('a')], [{ op: 'lock', product_id: 'a', quantity: 5 }], 'Али', T1);
    items = applyOps(items, [{ op: 'unlock', product_id: 'a' }, { op: 'lock', product_id: 'a', quantity: 5 }], 'Али', T2);
    expect(items[0].history).toHaveLength(1);
  });

  test('удаление незафиксированной и операции после него', () => {
    const items = applyOps([item('a'), item('b'), item('c')], [
      { op: 'remove', product_id: 'a' },
      { op: 'qty', product_id: 'c', quantity: 3 },
    ], 'Али', T1);
    expect(items.map((i) => i.product_id)).toEqual(['b', 'c']);
    expect(items[1].quantity).toBe(3);
  });

  test('исходный массив не мутируется', () => {
    const src = [item('a')];
    applyOps(src, [{ op: 'lock', product_id: 'a', quantity: 1 }], 'Али', T1);
    expect(src[0]).toMatchObject({ quantity: null, locked: false, history: [] });
  });
});

describe('parseOps', () => {
  test('мусор отбрасывается', () => {
    expect(parseOps('x')).toEqual([]);
    expect(parseOps([null, { op: 'qty' }, { op: 'lock', product_id: 'a', quantity: 'нет' }, { op: 'hack', product_id: 'a' }])).toEqual([]);
  });
  test('количество нормализуется', () => {
    expect(parseOps([{ op: 'qty', product_id: 'a', quantity: '2,5' }])).toEqual([{ op: 'qty', product_id: 'a', quantity: 2.5 }]);
  });
});

test('summarize: ноль — это посчитано', () => {
  expect(summarize([item('a', 0, true), item('b'), item('c', 2)])).toEqual({ total: 3, counted: 2, locked: 1 });
});

describe('buildInventoryXml', () => {
  test('дата ДД.ММ.ГГГГ, только посчитанные строки, экранирование', () => {
    const xml = buildInventoryXml({
      docDate: '2026-11-05',
      storeId: 'store-1',
      comment: 'Бар & кухня <ночь>',
      items: [{ product_id: 'a', quantity: 0 }, { product_id: 'b', quantity: null }, { product_id: 'c', quantity: 1.5 }],
    });
    expect(xml).toContain('<dateIncoming>05.11.2026</dateIncoming>');
    expect(xml).toContain('<status>PROCESSED</status>');
    expect(xml).toContain('<comment>Бар &amp; кухня &lt;ночь&gt;</comment>');
    expect(xml).toContain('<productId>a</productId><amountContainer>0</amountContainer>');
    expect(xml).toContain('<productId>c</productId><amountContainer>1.5</amountContainer>');
    expect(xml).not.toContain('<productId>b</productId>');
  });
});

describe('parseValidation', () => {
  test('успех: номер и учётные остатки', () => {
    const xml = '<incomingInventoryValidationResult><valid>true</valid><warning>false</warning><documentNumber>0073</documentNumber>' +
      '<store><id>s</id><code>1</code><name>Склад</name></store><items>' +
      '<item><product><id>p1</id><code>001</code><name>Лимон</name></product><expectedAmount>16.104000000</expectedAmount><actualAmount>17</actualAmount></item>' +
      '<item><product><id>p2</id><code>002</code><name>Апельсин</name></product><expectedAmount>-2.5</expectedAmount><actualAmount>0</actualAmount></item>' +
      '</items></incomingInventoryValidationResult>';
    const r = parseValidation(xml);
    expect(r.valid).toBe(true);
    expect(r.documentNumber).toBe('0073');
    expect(r.error).toBeNull();
    expect(r.expected.get('p1')).toBe(16.104);
    expect(r.expected.get('p2')).toBe(-2.5);
  });

  test('отказ: текст ошибки iiko', () => {
    const r = parseValidation('<documentValidationResult><valid>false</valid><errorMessage>Склад &quot;X&quot; не найден</errorMessage></documentValidationResult>');
    expect(r.valid).toBe(false);
    expect(r.error).toBe('Склад "X" не найден');
  });

  test('не XML — отказ с общим текстом', () => {
    expect(parseValidation('Internal Server Error')).toMatchObject({ valid: false, error: 'iiko отклонил документ' });
  });
});
