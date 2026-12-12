import { describe, it, expect } from 'vitest';
import { describeExpense } from './expense-categories';

const d = (s: string) => { const x = describeExpense(s); return `${x.title} · ${x.detail}`; };

describe('expense names', () => {
  it('cleans real names from the safe', () => {
    expect(d('ЗП сотрудников 21.10 - 31.10')).toBe('Зарплата · 21.10–31.10');
    expect(d('ЗП 10,09-20,09')).toBe('Зарплата · 10.09–20.09');
    expect(d('Зарплата 01-10.07')).toBe('Зарплата · 01.07–10.07');
    expect(d('Зарплата сотрудников 21-31 май')).toBe('Зарплата · 21.05–31.05');
    expect(d('Зарплата сотрудников 01-10 июнь')).toBe('Зарплата · 01.06–10.06');
    expect(d('Зарплата за 01.12 - 10.12')).toBe('Зарплата · 01.12–10.12');
    expect(d('ЗП 20-30.09')).toBe('Зарплата · 20.09–30.09');
    expect(d('Зарплата Азим ака за октябрь и ноябрь')).toBe('Зарплата · Азим ака октябрь и ноябрь');
    expect(d('аренда октябрь')).toBe('Аренда помещения · Октябрь');
    expect(d('Аренда помещение (нал)')).toBe('Аренда помещения · (наличными)');
    expect(d('роялти за август 5%')).toBe('Роялти · Август 5%');
    expect(d('Блогер Коканд (Нуриддин ака)').startsWith('Маркетинг · ')).toBe(true);
    expect(d('Подвал кафель')).toBe('Ремонт и стройка · Подвал кафель');
    expect(d('тошкент локма закуп')).toBe('Закуп продуктов · Тошкент локма');
    expect(describeExpense('премия').category).toBe('salary');
    expect(d('Зарплата · 01.12–10.12')).toBe('Зарплата · 01.12–10.12');
    expect(describeExpense('Прочее · вода для офиса', 'other').detail).toBe('Вода для офиса');
  });
});
