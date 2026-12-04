import { parseStringPromise } from 'xml2js';
import { withIikoSession, iikoGetText } from '@/lib/iiko';
import { withIikoWebSession, iikoWebFetch } from '@/lib/iiko-web';
import { resolveIikoCreds } from '@/lib/filial-iiko';
import { getNomenclature } from '@/lib/iiko-nomenclature';
import { getStoreBalances } from '@/lib/inventory-server';
import {
  buildControlRows, findMainStore, sameStore,
  type ControlRow, type Moved,
} from '@/lib/transfer-control';

const first = (v: unknown): string => (Array.isArray(v) ? (v.length ? first(v[0]) : '') : v == null ? '' : String(v));
const num = (v: unknown): number => {
  const n = parseFloat(first(v).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);

export type ControlInvoice = { id: string; number: string; date: string; items: number; sum: number };
export type ControlReport = {
  store: { id: string; name: string };
  from: string;
  to: string;
  invoices: ControlInvoice[];
  transfers: number;
  /** false — перемещения не загрузились, статусы «не ушло» ничего не значат. */
  transfersOk: boolean;
  rows: ControlRow[];
  movedWithoutArrival: ControlRow[];
  warnings: string[];
};

async function loadStores(filialId: number): Promise<{ id: string; name: string }[]> {
  const { xml: creds } = await resolveIikoCreds(filialId);
  return withIikoSession(async (token) => {
    const xml = await iikoGetText('corporation/stores', token, creds);
    if (!xml) return [];
    const out: { id: string; name: string }[] = [];
    const re = /<corporateItemDto>([\s\S]*?)<\/corporateItemDto>/g;
    const tag = (s: string, n: string) => (s.match(new RegExp(`<${n}>([^<]*)</${n}>`)) || [])[1]?.trim() || '';
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) {
      if (tag(m[1], 'type') === 'STORE' && tag(m[1], 'id')) out.push({ id: tag(m[1], 'id'), name: tag(m[1], 'name') });
    }
    return out;
  }, creds);
}

/** Накладные iiko (источник правды) → приход на основной склад по товарам. */
async function loadArrivals(filialId: number, mainId: string, from: string, to: string) {
  const { xml: creds } = await resolveIikoCreds(filialId);
  const xml = await withIikoSession((t) => iikoGetText(`documents/export/incomingInvoice?from=${from}&to=${to}`, t, creds), creds);
  if (xml == null) throw new Error('iiko не отдал накладные');
  const parsed = await parseStringPromise(xml, { explicitArray: true });
  const docs: Record<string, unknown>[] = parsed?.incomingInvoiceDtoes?.document || [];
  const arrived = new Map<string, number>();
  const invoices: ControlInvoice[] = [];
  for (const doc of docs) {
    if (first(doc.status).trim() === 'DELETED') continue;
    const defStore = first(doc.defaultStore).trim().toLowerCase();
    const itemsRoot = (doc.items as Record<string, unknown>[] | undefined)?.[0] as Record<string, unknown> | undefined;
    const items = (Array.isArray(itemsRoot?.item) ? itemsRoot!.item : []) as Record<string, unknown>[];
    let count = 0; let sum = 0;
    for (const it of items) {
      const store = (first(it.store).trim() || defStore).toLowerCase();
      if (store !== mainId.toLowerCase()) continue;
      const product = first(it.product).trim();
      const amount = num(it.amount);
      if (!product || amount <= 0) continue;
      arrived.set(product, (arrived.get(product) || 0) + amount);
      count++; sum += num(it.sum);
    }
    if (count > 0) {
      invoices.push({
        id: first(doc.id).trim(),
        number: first(doc.documentNumber).trim() || first(doc.incomingDocumentNumber).trim(),
        date: (first(doc.incomingDate) || first(doc.dateIncoming)).slice(0, 10),
        items: count, sum,
      });
    }
  }
  invoices.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
  return { arrived, invoices };
}

/** Читающий запрос к iikoWeb: сокет иногда обрывается (ETIMEDOUT), повторяем. */
async function withRetry<T>(step: string, fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; await new Promise((r) => setTimeout(r, 400 * (i + 1))); }
  }
  throw new Error(`${step}: ${last instanceof Error ? last.message : 'ошибка'}`);
}

/** Перемещения с основного склада из iikoWeb (в серверном API их выгрузки нет). */
async function loadTransfers(
  filialId: number, main: { id: string; name: string }, stores: { id: string; name: string }[], from: string, to: string,
) {
  const { web: creds } = await resolveIikoCreds(filialId);
  const nameOf = (v: unknown) => stores.find((s) => sameStore(v, s))?.name || (typeof v === 'string' ? v : '?');
  return withIikoWebSession(async (cookies, url) => {
    const qs = new URLSearchParams({ dateFrom: from, dateTo: to, store: process.env.IIKO_STORE_NUM || '170243' }).toString();
    const payload = await withRetry('список документов', async () => {
      const res = await iikoWebFetch(`${url}/api/documents/list?${qs}`, { cookies });
      if (!res.ok) throw new Error(`iikoWeb ${res.status}`);
      return res.json<any>();
    });
    const list: any[] = Array.isArray(payload) ? payload
      : Array.isArray(payload?.data?.documents) ? payload.data.documents
      : Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload?.documents) ? payload.documents : [];
    const mine = list.filter((d) => d?.type === 'INTERNAL_TRANSFER' && d?.status === 'PROCESSED' && d?.id && sameStore(d.storageFrom, main));

    const moved = new Map<string, Moved>();
    const queue = mine.slice(0, 200);
    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const d = queue[cursor++];
        const data = await withRetry('документ перемещения', async () => {
          const r = await iikoWebFetch(`${url}/api/documents/get/${d.id}?type=INTERNAL_TRANSFER`, { cookies });
          if (!r.ok) throw new Error(`iikoWeb ${r.status}`);
          return (await r.json<any>())?.data;
        });
        const dest = nameOf(data?.storageTo ?? d.storageTo);
        for (const it of Array.isArray(data?.items) ? data.items : []) {
          const pid = typeof it?.product === 'string' ? it.product : '';
          const amount = Number(it?.amount ?? 0);
          if (!pid || !(amount > 0)) continue;
          const cur = moved.get(pid) || { qty: 0, to: {} };
          cur.qty += amount;
          cur.to[dest] = (cur.to[dest] || 0) + amount;
          moved.set(pid, cur);
        }
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    return { moved, count: mine.length };
  }, creds);
}

export async function buildControlReport(filialId: number, from: string, to: string): Promise<ControlReport> {
  const stores = await loadStores(filialId);
  const main = findMainStore(stores);
  if (!main) throw new Error('В iiko не найден склад «Основной склад»');

  const warnings: string[] = [];
  const { xml: creds } = await resolveIikoCreds(filialId);
  const [{ arrived, invoices }, nomenclature] = await Promise.all([
    loadArrivals(filialId, main.id, from, to),
    getNomenclature(creds).catch(() => new Map()),
  ]);

  // Перемещать товар могут и на следующий день после прихода, поэтому окно
  // перемещений на сутки шире окна накладных.
  let moved = new Map<string, Moved>();
  let transfers = 0;
  let transfersOk = true;
  try {
    const t = await loadTransfers(filialId, main, stores, from, addDays(to, 1));
    moved = t.moved; transfers = t.count;
  } catch (e) {
    transfersOk = false;
    warnings.push(`Перемещения из iiko не загрузились: ${e instanceof Error ? e.message : 'ошибка'}. Статусы ниже ненадёжны — обнови страницу.`);
  }

  let balances: Map<string, number> | null = null;
  try {
    const list = await getStoreBalances(filialId, main.id, addDays(to, 1));
    balances = new Map(list.map((b) => [b.id, b.amount]));
  } catch {
    warnings.push('Остатки основного склада не загрузились.');
  }

  const info = (id: string) => {
    const n = nomenclature.get(id);
    return { name: n?.name || `Товар ${id.slice(0, 8)}…`, unit: n?.unit || '' };
  };
  const { arrivedRows, movedWithoutArrival } = buildControlRows(arrived, moved, balances, info);
  return { store: main, from, to, invoices, transfers, transfersOk, rows: arrivedRows, movedWithoutArrival, warnings };
}
