/**
 * Данные интерактивного плана Lokmaco для 3D-вида.
 *
 * ⚠️ Источник один — сам файл плана (public/plans/…html). Отдельную копию
 * координат не держим: план правят в его же редакторе, и копия разошлась бы
 * с ним на первой правке. Поэтому литералы `base`, `baseRooms`, `walls`, `RK`,
 * `subs` и стартовая расстановка `apply({...})` вынимаются из текста файла,
 * а поверх накладываются правки из localStorage — по тем же правилам, что у
 * плана (`apply` ниже — перенос его функции).
 *
 * Единицы — сантиметры плана: x вправо, y вниз (на «12 часов» кухни — верх).
 */

export type PlanItem = {
  n: number; r?: string; lb?: string; name: string; d: string;
  x: number; y: number; w: number; h: number;
  z?: string; k: string; q?: string;
  rd?: number; semi?: number; x0f?: number;
  ch?: [number, string]; cs?: string;
};
export type PlanRoom = {
  n: string | number; lb: string; name: string; fl?: '1' | 'b';
  x: number; y: number; w: number; h: number; st: string;
  gb?: [number, number]; gt?: [number, number]; dl?: [number, number]; dr?: [number, number];
  door?: 'top' | 'bottom' | 'left'; z?: string; q?: string;
};
export type PlanSub = {
  n: number; name: string; cnt: number; lv: 'на' | 'над' | 'под';
  at: [number | string, number, number][];
  sw?: number; sh?: number; w?: number; h?: number; d?: string; z?: string; q?: string;
  /** Сдвиг штуки от точки хозяина, когда план разбил аппарат на несколько. */
  dx?: number; dy?: number;
};
export type PlanData = {
  items: PlanItem[];
  rooms: Record<string, PlanRoom>;
  RK: string[];
  walls: number[][];
  subs: PlanSub[];
  kinds: Record<string, string>;
  /** Номер стола → его стулья в порядке, в каком их рисует план. */
  chairs: Record<string, PlanChair[]>;
};

export const PLAN_STORAGE_KEY = 'lokmaco-plan-v8';

/** Стул у стола: номер, который ему даёт план (chairOf), и цвет. */
export type PlanChair = { n: number; name: string; z: string; c: string };

/**
 * План сам делит предметы на штуки (аппараты по 2–3, диван на секции, 30 камер)
 * и нумерует стулья с 363-го по порядку отрисовки. Чтобы номера совпали с 2D
 * до единицы, выполняем этот же код плана, а не повторяем его.
 */
export function parsePlanHtml(html: string): PlanData {
  const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
  const cut = (from: string, to: string) => {
    const a = script.indexOf(from), b = script.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error(`В плане нет «${a < 0 ? from : to}»`);
    return script.slice(a, b);
  };
  const body = [
    '"use strict";',
    cut('const base=', 'let items='),
    'const esc=s=>String(s);const sel=0;',
    cut('function detail(', 'function subSvg('),
    'base.forEach(i=>detail(i,0,0));',
    'return {base,baseRooms,walls,RK,kinds,subs,CHT};',
  ].join('\n');
  const r = new Function(body)() as {
    base: PlanItem[]; baseRooms: Record<string, PlanRoom>; walls: number[][]; RK: string[];
    kinds: Record<string, string>; subs: PlanSub[];
    CHT: Record<string, { n: number; name: string; z: string }[]>;
  };
  const data: PlanData = {
    items: r.base.map((o) => ({ ...o })),
    rooms: JSON.parse(JSON.stringify(r.baseRooms)),
    walls: r.walls, RK: r.RK, kinds: r.kinds, subs: r.subs, chairs: {},
  };
  for (const [host, list] of Object.entries(r.CHT)) {
    const t = data.items.find((i) => String(i.n) === host);
    const c = t?.ch ? t.ch[1] : 'w';
    data.chairs[host] = list.map((o) => ({ n: o.n, name: o.name, z: o.z, c }));
  }
  // Стартовая расстановка, вшитая в план (то, что владелец уже передвинул).
  const m = /\n(?:try\{)?apply\((\{"items".*?\})\)(?:\}catch\(e\)\{\})?;?\n/.exec(script);
  if (m) applyState(data, JSON.parse(m[1]));
  return data;
}

const num = (v: unknown, a: number, b: number, d: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(a, Math.min(b, n)) : d;
};

type SavedState = {
  v?: number;
  rooms?: Record<string, Partial<Record<'x' | 'y' | 'w' | 'h', number>>>;
  items?: { n: number; r?: string; x: number; y: number; w: number; h: number }[];
};

/** Перенос `apply()` из плана: те же пропуски устаревших правок, те же пределы. */
export function applyState(data: PlanData, s: SavedState | null | undefined): void {
  if (!s || typeof s !== 'object' || s.v !== 7) return;
  const R = data.rooms;
  if (s.rooms) {
    for (const k of [...data.RK, 'W']) {
      const p = s.rooms[k];
      const r = R[k];
      if (p && k === 'C' && p.x === 496) p.x = r.x;
      if (p && k === 'R' && (p.h === 621 || p.h === 915)) continue;
      if (p && k === 'Y' && p.y === 375) continue;
      if (p && r) Object.assign(r, { x: num(p.x, -5000, 5000, r.x), y: num(p.y, -5000, 5000, r.y), w: num(p.w, 40, 3000, r.w), h: num(p.h, 40, 3000, r.h) });
    }
  }
  if (Array.isArray(s.items)) {
    for (const p of s.items) {
      if (p.n === 172 && (p.h === 50 || p.h > 300)) continue;
      if ([346, 347].includes(p.n) && p.w === 70) continue;
      if (p.n === 168 && ((p.x === 270 && p.y === 660) || (p.x === 400 && p.y === 985) || (p.x === 680 && p.y === 985))) continue;
      if ([157, 161, 165].includes(p.n) && p.x === 2128) continue;
      if (p.n === 343 && p.y < 345) continue;
      const it = data.items.find((i) => i.n === p.n);
      if (it && (p.r ?? (p.n === 76 ? 'Q' : (it.r || 'K'))) !== (it.r || 'K')) continue;
      if (it) Object.assign(it, { x: num(p.x, -200, 3000, it.x), y: num(p.y, -200, 3000, it.y), w: num(p.w, 10, 500, it.w), h: num(p.h, 10, 500, it.h) });
    }
  }
}

/* ---------- геометрия, как её считает план ---------- */

export const floorOfRoom = (d: PlanData, k: string): '1' | 'b' => (d.rooms[k]?.fl || '1') as '1' | 'b';
export const roomOf = (d: PlanData, i: PlanItem) => d.rooms[i.r || 'K'];
export const absBox = (d: PlanData, i: PlanItem) => {
  const r = roomOf(d, i);
  return { x: r.x + i.x, y: r.y + i.y, w: i.w, h: i.h };
};
export const itemFloor = (d: PlanData, i: PlanItem) => floorOfRoom(d, i.r || 'K');
export function hostRoom(d: PlanData, s: PlanSub): string {
  const h = s.at[0][0];
  if (typeof h === 'string') return h;
  const it = d.items.find((o) => o.n === h);
  return it ? it.r || 'K' : 'K';
}
export const subFloor = (d: PlanData, s: PlanSub) => floorOfRoom(d, hostRoom(d, s));
export function hostBox(d: PlanData, h: number | string) {
  if (typeof h === 'string') {
    const r = d.rooms[h];
    return r && { x: r.x, y: r.y, w: r.w, h: r.h };
  }
  const it = d.items.find((o) => o.n === h);
  return it && absBox(d, it);
}

/** Метка, как она подписана на плане: «191», «С3», «V40», «Д1». */
export const labelOf = (o: { n: number | string; lb?: string }) => String(o.lb || o.n);

/* ---------- стены ---------- */

export type Rect = { x: number; y: number; w: number; h: number };

/** Прямоугольник минус прямоугольник → до четырёх кусков. */
export function subtract(a: Rect, b: Rect): Rect[] {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 >= x2 || y1 >= y2) return [a];
  const out: Rect[] = [];
  if (a.y < y1) out.push({ x: a.x, y: a.y, w: a.w, h: y1 - a.y });
  if (y2 < a.y + a.h) out.push({ x: a.x, y: y2, w: a.w, h: a.y + a.h - y2 });
  if (a.x < x1) out.push({ x: a.x, y: y1, w: x1 - a.x, h: y2 - y1 });
  if (x2 < a.x + a.w) out.push({ x: x2, y: y1, w: a.x + a.w - x2, h: y2 - y1 });
  return out.filter((r) => r.w > 0.5 && r.h > 0.5);
}

/**
 * Стены этажа в том же порядке, в каком их рисует план.
 *
 * На плане стена — толстая обводка, а проёмы и стыки помещений получаются
 * тем, что поверх неё рисуется пол: пол следующего помещения закрывает
 * чужую стену под собой, «двери» — прямоугольники цвета пола. Здесь то же
 * самое, только вычитанием: каждое закрашивание вырезает кусок из уже
 * поставленных стен.
 */
export function wallsOfFloor(d: PlanData, floor: '1' | 'b'): { walls: Rect[]; fixtures: Rect[] } {
  let walls: Rect[] = [];
  const cut = (e: Rect) => { walls = walls.flatMap((w) => subtract(w, e)); };
  const add = (r: Rect) => walls.push(r);
  const on = (k: string) => floorOfRoom(d, k) === floor;
  const walled = d.RK.filter((k) => on(k) && d.rooms[k].st !== 'open' && d.rooms[k].st !== 'zone');
  const open = d.RK.filter((k) => on(k) && d.rooms[k].st === 'open');

  for (const k of [...walled, ...open]) {
    const r = d.rooms[k];
    const { x, y, w, h, st } = r;
    if (st === 'out' || st === 'plain') continue;
    cut({ x, y, w, h }); // пол помещения закрывает чужие стены под ним
    if (st === 'open') continue;
    if (st === 'hr') {
      add({ x, y: y - 16, w: w + 16, h: 16 });
      add({ x: x + w, y: y - 16, w: 16, h: h + 32 });
      add({ x, y: y + h, w: w + 16, h: 16 });
      continue;
    }
    if (st === 'hb') { add({ x, y: y + h, w, h: 16 }); continue; }
    if (st === 'tw') { add({ x, y: y - 16, w, h: 16 }); continue; }
    if (st === 'tb') { add({ x, y: y - 16, w, h: 16 }); add({ x, y: y + h, w, h: 16 }); continue; }
    const sw = st === 'booth' ? 10 : 16;
    add({ x: x - sw, y: y - sw, w: w + 2 * sw, h: sw });
    add({ x: x - sw, y: y + h, w: w + 2 * sw, h: sw });
    add({ x: x - sw, y, w: sw, h });
    add({ x: x + w, y, w: sw, h });
    if (r.gb) cut({ x: x + r.gb[0], y: y + h - 2, w: r.gb[1] - r.gb[0], h: sw + 4 });
    if (r.gt) cut({ x: x + r.gt[0], y: y - sw - 2, w: r.gt[1] - r.gt[0], h: sw + 4 });
    if (r.dl) cut({ x: x - sw - 2, y: y + r.dl[0], w: sw + 4, h: r.dl[1] - r.dl[0] });
    if (r.dr) cut({ x: x + w - 2, y: y + r.dr[0], w: sw + 4, h: r.dr[1] - r.dr[0] });
    if (r.door === 'top') cut({ x: x + w / 2 - 35, y: y - 10, w: 70, h: 20 });
    if (r.door === 'bottom') cut({ x: x + w / 2 - 45, y: y + h - 4, w: 90, h: 22 });
    if (r.door === 'left') cut({ x: x - 18, y: y + h / 2 - 45, w: 22, h: 90 });
  }

  const fixtures: Rect[] = [];
  if (floor === 'b') {
    const P = d.rooms.P;
    for (const [wx, wy, ww, wh, kind] of d.walls) {
      const r = { x: P.x + wx, y: P.y + wy, w: ww, h: wh };
      if (kind === 2) cut(r);
      else if (kind === 1) fixtures.push(r);
      else add(r);
    }
  }
  return { walls, fixtures };
}

/* ---------- высоты ---------- */

/** Высота предмета, см: из размера («…, высота 186»), иначе типовая по виду. */
export function heightOf(i: { k?: string; d?: string; name: string; w: number; h: number }): number {
  const m = /высота\s*(\d+)/i.exec(i.d || '');
  if (m) return Number(m[1]);
  if (/до потолка/i.test(i.d || '')) return 260;
  const name = i.name.toLowerCase();
  switch (i.k) {
    case 'cold': return name.startsWith('холодильник') ? 185 : 85;
    case 'cab': return Math.min(i.w, i.h) < 30 ? 30 : name.includes('баллон') ? 120 : name.includes('шкаф') ? 180 : 90;
    case 'rack': return 180;
    case 'lock': return 180;
    case 'stall': return 210;
    case 'sofa': return name.includes('кресло') || name.includes('стул') ? 85 : 80;
    case 'chair': return 85;
    case 'ht': case 'vip': return 75;
    case 'tv': return 110;
    case 'lamp': return 300;
    case 'play': return 220;
    case 'pool': return 45;
    case 'play2': return 90;
    case 'pos': return 100;
    case 'kazan': return 90;
    default: return 85;
  }
}

/** Стулья вокруг стола — ровно как их рисует план (detail()). */
export function chairsOf(i: PlanItem, X: number, Y: number): { r: Rect; color: string }[] {
  const out: { r: Rect; color: string }[] = [];
  const cx = X + i.w / 2, cy = Y + i.h / 2;
  if (i.k === 'vip') {
    const [cn, cc] = i.ch || [6, 'w'];
    const color = cc === 'r' ? '#c8322b' : '#ffffff';
    const per = cn >= 7 ? 3 : 2, fr = per === 3 ? [.17, .5, .83] : [.25, .75], two = cn === 6 || cn - 2 * per >= 2;
    const c = (x: number, y: number, w: number, h: number) => out.push({ r: { x, y, w, h }, color });
    if (i.w >= i.h) {
      for (const f of fr) { c(X + i.w * f - 15, Y - 34, 30, 28); c(X + i.w * f - 15, Y + i.h + 6, 30, 28); }
      c(X - 34, cy - 15, 28, 30); if (two) c(X + i.w + 6, cy - 15, 28, 30);
    } else {
      for (const f of fr) { c(X - 34, Y + i.h * f - 15, 28, 30); c(X + i.w + 6, Y + i.h * f - 15, 28, 30); }
      c(cx - 15, Y - 34, 30, 28); if (two) c(cx - 15, Y + i.h + 6, 30, 28);
    }
    return out;
  }
  if (i.k !== 'ht') return out;
  const color = i.ch ? ({ r: '#c8322b', g: '#3f9d4b', n: '#d8c9a3' } as Record<string, string>)[i.ch[1]] || '#ffffff' : '#d8d8d4';
  const c = (x: number, y: number) => out.push({ r: { x, y, w: 26, h: 26 }, color });
  const L2 = () => { c(X - 32, Y + i.h * .27 - 13); c(X - 32, Y + i.h * .73 - 13); };
  switch (i.cs) {
    case 'lr': L2(); c(X + i.w + 6, Y + i.h * .27 - 13); c(X + i.w + 6, Y + i.h * .73 - 13); if (i.ch && i.ch[0] === 5) c(cx - 13, Y - 32); break;
    case 'lr2': c(X - 32, cy - 13); c(X + i.w + 6, cy - 13); break;
    case '4': c(cx - 13, Y - 32); if (!(i.ch && i.ch[0] === 3)) c(cx - 13, Y + i.h + 6); c(X - 32, cy - 13); c(X + i.w + 6, cy - 13); break;
    case 'bl': case 'bs': L2(); break;
  }
  return out;
}
