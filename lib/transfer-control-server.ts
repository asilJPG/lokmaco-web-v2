import { parseStringPromise } from 'xml2js';
import { withIikoSession, iikoGetText } from '@/lib/iiko';
import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import { db, schema } from '@/db/client';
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
  /** Созданные, но не принятые получателем перемещения с основного склада. */
  pendingTransfers: PendingRow[];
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

type TItem = { product_id?: string; quantity?: number | string };

function addItems(map: Map<string, Moved>, items: unknown, dest: string) {
  for (const it of Array.isArray(items) ? (items as TItem[]) : []) {
    const pid = typeof it?.product_id === 'string' ? it.product_id : '';
    const qty = Number(it?.quantity ?? 0);
    if (!pid || !(qty > 0)) continue;
    const cur = map.get(pid) || { qty: 0, to: {} };
    cur.qty += qty;
    cur.to[dest] = (cur.to[dest] || 0) + qty;
    map.set(pid, cur);
  }
}

export type PendingRow = {
  id: string; created_at: string; creator: string; to: string; items: number; status: string; hours: number;
};

/**
 * Перемещения берём из собственной базы сайта, а не из iikoWeb: тот часто
 * обрывается, а главное — не принятое получателем перемещение в iiko ещё не
 * существует, и «забыл» нельзя было бы отличить от «ждёт подтверждения».
 *  - принятые лежат в pending_transfers (`accepted`), с id товара;
 *  - созданные, но не принятые — там же (`pending_*`);
 *  - прямые перемещения админа пишутся только в bot_actions и без id товара —
 *    их товары узнаём по названию. Принятые тоже попадают в bot_actions, поэтому
 *    дубль отсекаем по времени, складу и числу позиций.
 */
async function loadTransfers(
  filialId: number, main: { id: string; name: string }, from: string, to: string,
  idByName: (name: string) => string | null,
) {
  const since = new Date(`${from}T00:00:00+05:00`);
  const until = new Date(`${addDays(to, 2)}T00:00:00+05:00`);

  const fromPending = await db.select().from(schema.pendingTransfers).where(and(
    eq(schema.pendingTransfers.filialId, filialId),
    gte(schema.pendingTransfers.createdAt, since),
    lt(schema.pendingTransfers.createdAt, until),
  ));

  const moved = new Map<string, Moved>();
  const pending = new Map<string, Moved>();
  const pendingList: PendingRow[] = [];
  const accepted: { at: number; to: string; n: number }[] = [];
  let count = 0;
  for (const r of fromPending) {
    if (!sameStore(r.storeFrom, main)) continue;
    if (r.status === 'accepted') {
      count++;
      addItems(moved, r.items, r.storeToName);
      accepted.push({ at: r.updatedAt.getTime(), to: r.storeToName, n: Array.isArray(r.items) ? r.items.length : 0 });
    } else if (['pending_receiver', 'pending_sender', 'pending_creator', 'processing'].includes(r.status)) {
      addItems(pending, r.items, r.storeToName);
      pendingList.push({
        id: r.id,
        created_at: r.createdAt.toISOString(),
        creator: r.creatorName,
        to: r.storeToName,
        items: Array.isArray(r.items) ? r.items.length : 0,
        status: r.status,
        hours: Math.round((Date.now() - r.createdAt.getTime()) / 360_000) / 10,
      });
    }
  }
  pendingList.sort((a, b) => b.created_at.localeCompare(a.created_at));

  const logged = await db.select().from(schema.botActions).where(and(
    eq(schema.botActions.filialId, filialId),
    eq(schema.botActions.actionType, 'transfer'),
    gte(schema.botActions.createdAt, since),
    lt(schema.botActions.createdAt, until),
  ));
  for (const r of logged) {
    const d = (r.details || {}) as Record<string, unknown>;
    if (!sameStore(d.store_from ?? d.store_from_name, main)) continue;
    const items = Array.isArray(d.items) ? (d.items as { product_id?: string; product_name?: string; quantity?: number }[]) : [];
    const toName = String(d.store_to_name || d.store_to || '?');
    const t = r.createdAt.getTime();
    if (accepted.some((a) => a.to === toName && a.n === items.length && Math.abs(a.at - t) < 10 * 60_000)) continue;
    count++;
    addItems(moved, items.map((it) => ({ product_id: it.product_id || idByName(it.product_name || '') || '', quantity: it.quantity })), toName);
  }
  return { moved, pending, pendingList, count };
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
  const idsByName = new Map<string, string>();
  for (const [id, n] of nomenclature as Map<string, { name: string }>) idsByName.set(n.name.trim().toLowerCase(), id);
  const t = await loadTransfers(filialId, main, from, to, (name) => idsByName.get(name.trim().toLowerCase()) || null);
  const moved = t.moved;
  const transfers = t.count;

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
  const { arrivedRows, movedWithoutArrival } = buildControlRows(arrived, moved, t.pending, balances, info);
  return { store: main, from, to, invoices, transfers, pendingTransfers: t.pendingList, rows: arrivedRows, movedWithoutArrival, warnings };
}
