import { describe, expect, it } from 'vitest';
import { AT_TABLES, parseEquipmentCsv, parseUnitCsv, placeKey, planLabels, roomsOf } from './csv';

const HEAD = 'Категория;Название;Размер;Кол-во;Цена за 1 шт;Сумма;Где стоит;Номера на плане;Примечание';

describe('parseEquipmentCsv', () => {
  it('берёт строки как есть, пустая цена — null', () => {
    const rows = parseEquipmentCsv(`\uFEFF${HEAD}\nПолки;Полка;;1;;;Подвал, зал;191;\nПолки;"Стол; большой";112 × 30;2;1 075 000;2150000;"Кухня (1); Бар (1)";"289, 290";"с ""кавычками"""\n`);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ line: 2, unitPrice: null, total: null, quantity: 1, planNumbers: '191' });
    expect(rows[1]).toMatchObject({ name: 'Стол; большой', unitPrice: 1075000, total: 2150000, note: 'с "кавычками"' });
  });

  it('ругается на чужую шапку и на мусор в цене', () => {
    expect(() => parseEquipmentCsv('a;b\n1;2')).toThrow(/шапка/);
    expect(() => parseEquipmentCsv(`${HEAD}\nA;B;;1;abc;;;;`)).toThrow(/Строка 2/);
  });
});

describe('roomsOf / planLabels', () => {
  it('режет помещения по «;» и убирает пояснение в скобках', () => {
    expect(roomsOf('Первый этаж, Основной зал (2, на стейшнах); Подвал, зал (1)')).toEqual(['Первый этаж, Основной зал', 'Подвал, зал']);
    expect(roomsOf('')).toEqual([]);
  });
  it('номера на плане', () => {
    expect(planLabels('289, 290, 291')).toEqual(['289', '290', '291']);
    expect(planLabels('С3')).toEqual(['С3']);
    expect(planLabels('')).toEqual([]);
  });
});

describe('parseUnitCsv (список по штукам)', () => {
  const text = '\uFEFFНомер;№ на плане;Категория;Название;Где;Размер;Цена, сум;Примечание\r\n'
    + '001;191;Стеллажи и полки;Полка;Подвал, комната мамы и ребёнка;;1071000;"90$; доля"\r\n'
    + '002;35;Стеллажи и полки;Полка для вафель;Первый этаж, Кухня;;;\r\n'
    + '003;;Касса;Колонка;Первый этаж, Основной зал;;602933.33;\r\n'
    + ';;;ИТОГО;;;1673933;\r\n';
  it('по строке на вещь, ИТОГО отдельно, пустая цена — null', () => {
    const u = parseUnitCsv(text);
    expect(u.total).toBe(1673933);
    expect(u.rows.map((r) => [r.number, r.planNumbers, r.quantity, r.total])).toEqual([
      ['001', '191', 1, 1071000], ['002', '35', 1, null], ['003', '', 1, 602933.33],
    ]);
    expect(u.rows[0].note).toBe('90$; доля');
  });
  it('стулья у столов — одной группой', () => {
    expect(roomsOf('у стола С10')).toEqual([AT_TABLES]);
    expect(placeKey('у стола V40')).toBe(AT_TABLES);
    expect(placeKey('Подвал, зал')).toBe('Подвал, зал');
  });
});
