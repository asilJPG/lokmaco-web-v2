/**
 * Разбор выгрузки «Список оборудования с планом» (CSV, разделитель «;», UTF-8).
 *
 * Строки берутся как есть: ничего не объединяем и не досчитываем. Пустая цена
 * или сумма остаётся `null` — на сайте это «без цены», а не ноль.
 */

export type EquipmentCsvRow = {
  line: number;
  category: string;
  name: string;
  size: string;
  quantity: number | null;
  unitPrice: number | null;
  total: number | null;
  location: string;
  planNumbers: string;
  note: string;
};

export const EQUIPMENT_CSV_HEADER = ['Категория', 'Название', 'Размер', 'Кол-во', 'Цена за 1 шт', 'Сумма', 'Где стоит', 'Номера на плане', 'Примечание'];

/** CSV с кавычками: «;» и переводы строк внутри "…" — часть значения. */
export function parseCsv(text: string, sep = ';'): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

/** «1 075 000», «1075000», «1075000,5» → число; пусто → null; мусор → ошибка. */
export function parseMoney(raw: string): number | null {
  const s = raw.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (!s) return null;
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`не число: «${raw}»`);
  return Number(s);
}

export function parseEquipmentCsv(text: string): EquipmentCsvRow[] {
  const rows = parseCsv(text);
  const head = rows[0]?.map((h) => h.trim()) || [];
  if (EQUIPMENT_CSV_HEADER.some((h, i) => head[i] !== h)) {
    throw new Error(`Неожиданная шапка: ${head.join(' | ')}`);
  }
  return rows.slice(1).map((r, i) => {
    const line = i + 2;
    if (r.length !== EQUIPMENT_CSV_HEADER.length) throw new Error(`Строка ${line}: ${r.length} колонок вместо ${EQUIPMENT_CSV_HEADER.length}`);
    const v = r.map((x) => x.trim());
    try {
      const qty = parseMoney(v[3]);
      return {
        line,
        category: v[0], name: v[1], size: v[2],
        quantity: qty === null ? null : Math.round(qty),
        unitPrice: parseMoney(v[4]),
        total: parseMoney(v[5]),
        location: v[6], planNumbers: v[7], note: v[8],
      };
    } catch (e) {
      throw new Error(`Строка ${line}: ${(e as Error).message}`);
    }
  });
}

export const UNIT_CSV_HEADER = ['Номер', '№ на плане', 'Категория', 'Название', 'Где', 'Размер', 'Цена, сум', 'Примечание'];

export type UnitCsv = {
  rows: (EquipmentCsvRow & { number: string })[];
  /** Сумма из строки «ИТОГО» файла — по ней сверяется импорт. */
  total: number | null;
};

/**
 * «Список по штукам»: одна строка — одна вещь со своим номером (001…).
 * Количество у каждой 1, цена за штуку она же и сумма. Строка «ИТОГО» — не вещь.
 */
export function parseUnitCsv(text: string): UnitCsv {
  const rows = parseCsv(text);
  const head = rows[0]?.map((h) => h.trim()) || [];
  if (UNIT_CSV_HEADER.some((h, i) => head[i] !== h)) throw new Error(`Неожиданная шапка: ${head.join(' | ')}`);
  let total: number | null = null;
  const out: UnitCsv['rows'] = [];
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    if (r.length !== UNIT_CSV_HEADER.length) throw new Error(`Строка ${line}: ${r.length} колонок вместо ${UNIT_CSV_HEADER.length}`);
    const v = r.map((x) => x.trim());
    try {
      if (!v[0] && v[3] === 'ИТОГО') { total = parseMoney(v[6]); return; }
      if (!/^\d+$/.test(v[0])) throw new Error(`номер «${v[0]}» — не число`);
      const price = parseMoney(v[6]);
      out.push({
        line, number: v[0],
        category: v[2], name: v[3], size: v[5],
        quantity: 1, unitPrice: price, total: price,
        location: v[4], planNumbers: v[1], note: v[7],
      });
    } catch (e) {
      throw new Error(`Строка ${line}: ${(e as Error).message}`);
    }
  });
  return { rows: out, total };
}

/** У стульев место записано как «у стола С10» — в фильтре и итогах они одной группой. */
export const AT_TABLES = 'У столов (стулья)';
const placeGroup = (p: string) => (/^у стола\s/i.test(p) ? AT_TABLES : p);

/** Помещения строки: «Подвал, Кухня (3); Первый этаж, Бар» → два помещения без пояснения в скобках. */
export function roomsOf(location: string): string[] {
  return String(location || '')
    .split(';')
    .map((p) => placeGroup(p.replace(/\s*\([^()]*\)\s*$/, '').trim()))
    .filter(Boolean);
}

/** Ключ строки в «Итогах по помещениям»: место как записано, стулья у столов — вместе. */
export const placeKey = (location: string) => placeGroup(String(location || '').trim());

/** Номера на плане: «289, 290, 291» / «С3» / «V40» → отдельные метки. */
export function planLabels(planNumbers: string): string[] {
  return String(planNumbers || '').split(/[,;]\s*|\s+/).map((s) => s.trim()).filter(Boolean);
}
