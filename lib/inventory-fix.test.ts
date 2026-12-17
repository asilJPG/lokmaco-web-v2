import { describe, test, expect } from 'vitest';
import { findFixPlan, type FixLine } from './inventory-fix';

const MAIN = { id: 'm', name: 'Основной склад' };
const KITCHEN = { id: 'k', name: 'Кухня главная' };
const BASEMENT = { id: 'c', name: 'Кухня подвал' };
const BAR = { id: 'b', name: 'Бар' };
const PREP = { id: 'p', name: 'Заготовочный цех' };

function line(store: typeof MAIN, product: string, diff: number, doc = 1, name = product): FixLine {
  return { store, doc_id: doc, doc_date: '2026-12-15', product_id: product, product_name: name, unit: 'шт', diff };
}

describe('findFixPlan', () => {
  test('губка: на Основном 29 при книжном 30, на Кухне +1 — не создали перемещение', () => {
    const plan = findFixPlan([line(MAIN, 'губка', -1, 1), line(KITCHEN, 'губка', 1, 2)]);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ kind: 'missing_transfer', source: 'Основной склад', source_diff: -1, source_left: 0 });
    expect(plan[0].moves).toEqual([{ target: 'Кухня главная', qty: 1, target_diff: 1 }]);
    expect(plan[0].docs.sort()).toEqual([1, 2]);
  });

  test('мука −50 на Основном раскидывается на три склада, остаток ноль', () => {
    const plan = findFixPlan([
      line(MAIN, 'мука', -50), line(PREP, 'мука', 10), line(KITCHEN, 'мука', 20), line(BASEMENT, 'мука', 20),
    ]);
    expect(plan).toHaveLength(1);
    expect(plan[0].moves.map((m) => [m.target, m.qty]).sort()).toEqual([
      ['Заготовочный цех', 10], ['Кухня главная', 20], ['Кухня подвал', 20],
    ]);
    expect(plan[0].source_left).toBe(0);
  });

  test('излишков не хватает — остаток недостачи показываем', () => {
    const plan = findFixPlan([line(MAIN, 'мука', -50), line(KITCHEN, 'мука', 20)]);
    expect(plan[0].source_left).toBe(-30);
  });

  test('излишков больше — остаток излишка на складе показываем', () => {
    const plan = findFixPlan([line(MAIN, 'мука', -5), line(KITCHEN, 'мука', 8)]);
    expect(plan[0].moves[0].qty).toBe(5);
    expect(plan[0].targets_left).toEqual([{ store: 'Кухня главная', left: 3 }]);
  });

  test('книжный −11 на Основном, факт 0 (+11) и недостача на Баре — лишнее перемещение', () => {
    const plan = findFixPlan([line(MAIN, 'сахар', 11), line(BAR, 'сахар', -11)]);
    expect(plan[0]).toMatchObject({ kind: 'extra_transfer', source_left: 0 });
    expect(plan[0].moves).toEqual([{ target: 'Бар', qty: 11, target_diff: -11 }]);
  });

  test('однонаправленные расхождения не пара', () => {
    expect(findFixPlan([line(MAIN, 'молоко', -2), line(KITCHEN, 'молоко', -1)])).toEqual([]);
    expect(findFixPlan([line(KITCHEN, 'молоко', 2), line(BAR, 'молоко', -2)])).toEqual([]);
  });

  test('смеси сверяются с Заготовочным цехом', () => {
    const plan = findFixPlan([line(PREP, 'смесь', -3, 1, 'Смесь вафельная'), line(KITCHEN, 'смесь', 3, 2, 'Смесь вафельная')]);
    expect(plan[0]).toMatchObject({ kind: 'missing_transfer', source: 'Заготовочный цех', source_left: 0 });
  });

  test('несколько пересчётов склада за период складываются', () => {
    const plan = findFixPlan([line(MAIN, 'губка', -1, 1), line(MAIN, 'губка', -1, 3), line(KITCHEN, 'губка', 2, 2)]);
    expect(plan[0].moves[0].qty).toBe(2);
  });
});
