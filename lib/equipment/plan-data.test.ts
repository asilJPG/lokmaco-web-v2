import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { applyState, labelOf, parsePlanHtml, subtract, wallsOfFloor, heightOf } from './plan-data';

const html = readFileSync(join(process.cwd(), 'public/plans/lokmaco-2026-12-24.html'), 'utf8');

describe('parsePlanHtml', () => {
  it('вынимает предметы, помещения, аппараты и стены', () => {
    const d = parsePlanHtml(html);
    expect(d.items.length).toBeGreaterThan(250);
    expect(d.subs.length).toBeGreaterThan(60);
    expect(d.RK).toContain('K');
    expect(d.rooms.K.name).toBe('Кухня');
    expect(d.walls.length).toBeGreaterThan(10);
    expect(d.items.find((i) => i.n === 88)?.lb).toBe('С3');
  });

  it('штуки и стулья — с теми же номерами, что на 2D-плане', () => {
    const d = parsePlanHtml(html);
    const chairs = Object.values(d.chairs).flat();
    expect(chairs.length).toBe(140);
    expect(Math.max(...chairs.map((c) => c.n))).toBe(546);
    expect(d.subs.find((s) => s.n === 369)?.name).toBe('Полка для вафель (2 из 2)');
    expect(d.items.find((i) => i.n === 172)?.name).toBe('Диван, секция 1 из 3');
    expect(d.subs.filter((s) => s.name.startsWith('Камера ')).length).toBe(30);
  });

  it('применяет вшитую расстановку', () => {
    const d = parsePlanHtml(html);
    // apply({...}) в плане двигает стол 86 на x=1875 и кассу C на x=496 (C пропускается правилом).
    expect(d.items.find((i) => i.n === 86)?.x).toBe(1875);
    expect(d.rooms.Z.w).toBe(1167);
  });

  it('правки из localStorage — по правилам плана', () => {
    const d = parsePlanHtml(html);
    applyState(d, { v: 7, items: [{ n: 1, r: 'K', x: 10, y: 20, w: 77, h: 89 }, { n: 2, r: 'B', x: 0, y: 0, w: 10, h: 10 }] });
    expect(d.items.find((i) => i.n === 1)).toMatchObject({ x: 10, y: 20 });
    expect(d.items.find((i) => i.n === 2)?.x).toBe(401); // чужое помещение — правка не применяется
    applyState(d, { v: 6, items: [{ n: 1, x: 99, y: 0, w: 77, h: 89 }] });
    expect(d.items.find((i) => i.n === 1)?.x).toBe(10);
  });

  it('стены есть на обоих этажах', () => {
    const d = parsePlanHtml(html);
    expect(wallsOfFloor(d, '1').walls.length).toBeGreaterThan(10);
    expect(wallsOfFloor(d, 'b').walls.length).toBeGreaterThan(10);
  });

  it('метки как на плане', () => {
    expect(labelOf({ n: 66, lb: 'V40' })).toBe('V40');
    expect(labelOf({ n: 191 })).toBe('191');
  });
});

describe('subtract / heightOf', () => {
  it('вырезает проём из стены', () => {
    expect(subtract({ x: 0, y: 0, w: 100, h: 10 }, { x: 40, y: -5, w: 20, h: 20 })).toEqual([
      { x: 0, y: 0, w: 40, h: 10 }, { x: 60, y: 0, w: 40, h: 10 },
    ]);
    expect(subtract({ x: 0, y: 0, w: 10, h: 10 }, { x: 50, y: 50, w: 1, h: 1 })).toEqual([{ x: 0, y: 0, w: 10, h: 10 }]);
  });
  it('высота из размера или по виду', () => {
    expect(heightOf({ k: 'cold', d: '60 × 80, высота 186', name: 'Холодильник', w: 80, h: 60 })).toBe(186);
    expect(heightOf({ k: 'rack', d: '', name: 'Стеллаж', w: 50, h: 130 })).toBe(180);
  });
});
