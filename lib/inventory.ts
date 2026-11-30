/**
 * Инвентаризация склада: черновик живёт на сайте, в iiko уходит одним
 * документом при проведении. Здесь только чистая логика — без базы и сети,
 * чтобы одни и те же правила работали и на сервере, и в браузере (оптимистичное
 * обновление) и покрывались тестами.
 */

/** Одна фиксация строки: сколько зафиксировали, кто и когда. */
export type InvCommit = { qty: number; at: string; by: string };

export type InvItem = {
  product_id: string;
  product_name: string;
  unit: string;
  /** null — позицию ещё не посчитали. Ноль — посчитали, товара нет. */
  quantity: number | null;
  /** Зафиксирована: количество и саму строку нельзя менять, пока не снимут. */
  locked: boolean;
  /** Каждая фиксация с новым количеством — как пересчёты строки в iiko. */
  history: InvCommit[];
  /** Учётный остаток по ответу iiko — появляется после проведения. */
  book?: number | null;
};

export type InvStatus = 'draft' | 'sending' | 'sent';

export type InvDetails = {
  status: InvStatus;
  store_id: string;
  store_name: string;
  /** Дата документа, YYYY-MM-DD по Ташкенту. */
  doc_date: string;
  comment: string;
  items: InvItem[];
  created_by: string;
  updated_at: string;
  updated_by: string;
  deleted_at?: string | null;
  deleted_by?: string | null;
  last_error?: string | null;
  sending_at?: string | null;
  sent_at?: string | null;
  sent_by?: string | null;
  /** Сколько непосчитанных строк не попало в документ. */
  skipped?: number;
};

export type InvOp =
  | { op: 'add'; product_id: string; product_name: string; unit: string }
  | { op: 'qty'; product_id: string; quantity: number | null }
  | { op: 'lock'; product_id: string; quantity: number }
  | { op: 'unlock'; product_id: string }
  | { op: 'remove'; product_id: string };

export const MAX_ITEMS = 3000;
const MAX_QTY = 10_000_000;

/** Количество: неотрицательное, до граммов. Мусор → null. */
export function normQty(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > MAX_QTY) return null;
  return Math.round(n * 1000) / 1000;
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/** Операции из запроса: всё непонятное отбрасываем, а не роняем сохранение. */
export function parseOps(raw: unknown): InvOp[] {
  if (!Array.isArray(raw)) return [];
  const out: InvOp[] = [];
  for (const r of raw.slice(0, MAX_ITEMS * 2)) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const product_id = str(o.product_id, 64);
    if (!product_id) continue;
    switch (o.op) {
      case 'add': {
        const product_name = str(o.product_name, 300);
        if (product_name) out.push({ op: 'add', product_id, product_name, unit: str(o.unit, 20) || 'шт' });
        break;
      }
      case 'qty':
        out.push({ op: 'qty', product_id, quantity: normQty(o.quantity) });
        break;
      case 'lock': {
        const quantity = normQty(o.quantity);
        if (quantity !== null) out.push({ op: 'lock', product_id, quantity });
        break;
      }
      case 'unlock':
        out.push({ op: 'unlock', product_id });
        break;
      case 'remove':
        out.push({ op: 'remove', product_id });
        break;
    }
  }
  return out;
}

/**
 * Применить операции к строкам. Зафиксированную строку не меняет ни `qty`, ни
 * `remove` — только `unlock`. История пополняется на фиксации, если количество
 * отличается от прошлой фиксации: «было 44 → стало 47».
 */
export function applyOps(items: InvItem[], ops: InvOp[], who: string, nowIso: string): InvItem[] {
  // Копируем только тронутые строки: в браузере по ссылке на строку решается,
  // перерисовывать ли её, а строк бывает под тысячу. Тронутые помним по
  // product_id, а не по позиции — новые строки встают в начало и сдвигают всех.
  const list = items.slice();
  const index = new Map<string, number>();
  const reindex = () => {
    index.clear();
    list.forEach((it, i) => index.set(it.product_id, i));
  };
  reindex();
  const own = new Set<string>();
  const edit = (i: number): InvItem => {
    const cur = list[i];
    if (!own.has(cur.product_id)) {
      list[i] = { ...cur, history: [...(cur.history || [])] };
      own.add(cur.product_id);
    }
    return list[i];
  };

  for (const op of ops) {
    const i = index.get(op.product_id);
    if (op.op === 'add') {
      if (i !== undefined || list.length >= MAX_ITEMS) continue;
      // Новый товар — наверх, под поле поиска: иначе после каждого добавления
      // приходится листать вниз к новой строке и обратно вверх к поиску.
      list.unshift({ product_id: op.product_id, product_name: op.product_name, unit: op.unit, quantity: null, locked: false, history: [] });
      own.add(op.product_id);
      reindex();
      continue;
    }
    if (i === undefined) continue;
    const cur = list[i];
    if (op.op === 'qty') {
      if (!cur.locked && cur.quantity !== op.quantity) edit(i).quantity = op.quantity;
    } else if (op.op === 'lock') {
      if (cur.locked) continue;
      const it = edit(i);
      it.quantity = op.quantity;
      it.locked = true;
      const last = it.history[it.history.length - 1];
      if (!last || last.qty !== op.quantity) it.history.push({ qty: op.quantity, at: nowIso, by: who });
    } else if (op.op === 'unlock') {
      if (cur.locked) edit(i).locked = false;
    } else if (op.op === 'remove') {
      if (cur.locked) continue;
      list.splice(i, 1);
      own.delete(op.product_id);
      reindex();
    }
  }
  return list;
}

export function summarize(items: InvItem[]): { total: number; counted: number; locked: number } {
  let counted = 0, locked = 0;
  for (const it of items) {
    if (it.quantity !== null) counted++;
    if (it.locked) locked++;
  }
  return { total: items.length, counted, locked };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Тело для `documents/import/incomingInventory`.
 *
 * `useDefaultDocumentTime` — iiko сама ставит время инвентаризации (у нас это
 * 23:59 даты документа, как у документов, заведённых в самом iiko). В документ
 * идут только посчитанные строки: непосчитанная — это «не трогали», а не ноль.
 */
export function buildInventoryXml(input: {
  docDate: string;
  storeId: string;
  comment: string;
  items: { product_id: string; quantity: number | null }[];
}): string {
  const [y, m, d] = input.docDate.split('-');
  const itemsXml = input.items
    .filter((it) => it.quantity !== null)
    .map((it) => `<item><status>SAVE</status><productId>${escapeXml(it.product_id)}</productId><amountContainer>${it.quantity}</amountContainer></item>`)
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8"?><document>' +
    `<dateIncoming>${d}.${m}.${y}</dateIncoming>` +
    '<useDefaultDocumentTime>true</useDefaultDocumentTime>' +
    '<status>PROCESSED</status>' +
    `<storeId>${escapeXml(input.storeId)}</storeId>` +
    `<comment>${escapeXml(input.comment)}</comment>` +
    `<items>${itemsXml}</items>` +
    '</document>'
  );
}

function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? unescapeXml(m[1].trim()) : null;
}

export type InvValidation = {
  valid: boolean;
  documentNumber: string | null;
  error: string | null;
  /** Учётный остаток на момент документа по каждому товару. */
  expected: Map<string, number>;
};

/** Ответ iiko на импорт/проверку инвентаризации. */
export function parseValidation(xml: string): InvValidation {
  const expected = new Map<string, number>();
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const id = /<product>\s*<id>([^<]+)<\/id>/.exec(m[1])?.[1];
    const amount = parseFloat(tag(m[1], 'expectedAmount') ?? '');
    if (id && Number.isFinite(amount)) expected.set(id.trim(), Math.round(amount * 1000) / 1000);
  }
  // Блок <items> вырезаем: внутри него могут быть свои теги с теми же именами.
  const head = xml.replace(/<items>[\s\S]*<\/items>/, '');
  const valid = /<valid>\s*true\s*<\/valid>/i.test(head);
  const error = [tag(head, 'errorMessage'), tag(head, 'additionalInfo')].filter(Boolean).join(' · ') || null;
  return { valid, documentNumber: tag(head, 'documentNumber'), error: valid ? null : error || 'iiko отклонил документ', expected };
}

export function isIsoDate(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
}
