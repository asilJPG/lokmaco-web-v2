import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '@/db/client';
import { requireSession } from '@/lib/auth-session';
import { canAccess } from '@/lib/access';
import { getUserPermissions } from '@/lib/user-permissions';
import { getCurrentFilialIds } from '@/lib/current-filial';
import { resolveIikoCreds } from '@/lib/filial-iiko';
import { withIikoSession, iikoGet, iikoPostXmlText } from '@/lib/iiko';
import { buildInventoryXml, parseValidation, type InvDetails, type InvItem, type InvValidation } from '@/lib/inventory';

/**
 * Черновики и проведённые инвентаризации лежат в `bot_actions`, как и остальная
 * история сайта: база общая с легаси, и новая таблица означала бы DDL на ней.
 * Черновик — свой тип, чтобы легаси-история его не показывала; при проведении
 * строка становится обычной `inventory` с номером документа iiko.
 */
export const DRAFT_TYPE = 'inventory_draft';
export const SENT_TYPE = 'inventory';

// Роли и ограничение по складу — как были в старом роуте (из легаси).
const ALLOWED_ROLES = ['admin', 'director', 'kitchen', 'prep_chef', 'bar', 'supplier', 'accountant'];
const MANAGER_ROLES = ['admin', 'director', 'accountant'];

export type InvActor = {
  name: string;
  tgId: number | null;
  /** Роль привязана к складу (`bar:<storeId>`) — чужие склады не видит. */
  ownStoreId: string | null;
  canManageAll: boolean;
  /** Право «Остатки»: без него пересчёт идёт вслепую. */
  canSeeBalances: boolean;
  filialIds: number[];
};

export async function getInvActor(): Promise<InvActor | Response> {
  const session = await requireSession();
  const [baseRole, storeId] = session.role.split(':');
  if (!ALLOWED_ROLES.includes(baseRole)) {
    return Response.json({ error: 'Доступ запрещен для вашей роли' }, { status: 403 });
  }
  const filialIds = await getCurrentFilialIds();
  if (filialIds.length === 0) return Response.json({ error: 'Нет филиала' }, { status: 400 });
  const canManageAll = MANAGER_ROLES.includes(baseRole);
  const canSeeBalances = canAccess(session.role, 'balances', await getUserPermissions(session.id));
  return { name: session.name, tgId: session.tgId, ownStoreId: canManageAll ? null : storeId || null, canManageAll, canSeeBalances, filialIds };
}

export function canSeeStore(actor: InvActor, storeId: string): boolean {
  return !actor.ownStoreId || actor.ownStoreId === storeId;
}

export type InvRow = typeof schema.botActions.$inferSelect;

/** Легаси-записи `inventory` писались без статуса и части полей — дополняем. */
export function detailsOf(row: InvRow): InvDetails {
  const d = (row.details || {}) as Partial<InvDetails>;
  const created = row.createdAt.toISOString();
  return {
    status: d.status || (row.actionType === SENT_TYPE ? 'sent' : 'draft'),
    store_id: d.store_id || '',
    store_name: d.store_name || '',
    doc_date: d.doc_date || created.slice(0, 10),
    comment: d.comment || '',
    items: (Array.isArray(d.items) ? d.items : []).map((it: Partial<InvItem>) => ({
      product_id: it.product_id || '',
      product_name: it.product_name || 'Товар',
      unit: it.unit || 'шт',
      quantity: typeof it.quantity === 'number' ? it.quantity : null,
      locked: Boolean(it.locked),
      history: Array.isArray(it.history) ? it.history : [],
      book: typeof it.book === 'number' ? it.book : null,
    })),
    created_by: d.created_by || row.userName || '',
    updated_at: d.updated_at || created,
    updated_by: d.updated_by || row.userName || '',
    deleted_at: d.deleted_at || null,
    last_error: d.last_error || null,
    sending_at: d.sending_at || null,
    sent_at: d.sent_at || (row.actionType === SENT_TYPE ? created : null),
    sent_by: d.sent_by || (row.actionType === SENT_TYPE ? row.userName || '' : null),
    skipped: d.skipped || 0,
  };
}

export function parseInvId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Складовщик считает вслепую: учётного остатка и разницы он не видит ни на сайте,
 * ни в ответах API — иначе пересчёт превращается в «подгонку под остаток».
 * Видят их те, у кого есть право «Остатки» (снимается галочкой в «Права»).
 */
export function docJson(row: InvRow, d: InvDetails, actor?: InvActor) {
  const blind = !!actor && !actor.canSeeBalances;
  const items = blind ? d.items.map((it) => ({ ...it, book: null })) : d.items;
  return { id: row.id, document_number: row.documentNumber, created_at: row.createdAt.toISOString(), ...d, items, blind };
}

export function rowFilter(actor: InvActor, id?: number) {
  return and(
    inArray(schema.botActions.filialId, actor.filialIds),
    inArray(schema.botActions.actionType, [DRAFT_TYPE, SENT_TYPE]),
    id === undefined ? undefined : eq(schema.botActions.id, id),
  );
}

/** Доступна ли запись этому человеку. Удалённый черновик — как отсутствующий. */
export function visibleTo(actor: InvActor, d: InvDetails): boolean {
  return !d.deleted_at && canSeeStore(actor, d.store_id);
}

export type BalanceItem = { id: string; amount: number };

/**
 * Учётные остатки склада на конец даты документа — на этот момент iiko и
 * проводит инвентаризацию (23:59), поэтому разница на сайте совпадает с той,
 * что посчитает iiko, даже если документ задним числом.
 *
 * Берём отчёт серверного API, а не `lite-stock` iikoWeb: тот отдаёт весь
 * справочник по всем складам (~6 МБ, 40+ секунд), этот — один склад за 50 мс.
 */
export async function getStoreBalances(filialId: number, storeId: string, docDate: string): Promise<BalanceItem[]> {
  const { xml: creds } = await resolveIikoCreds(filialId);
  const qs = new URLSearchParams({ timestamp: `${docDate}T23:59:00`, store: storeId }).toString();
  const rows = await withIikoSession(
    (token) => iikoGet<{ product?: string; amount?: number }[]>(`v2/reports/balance/stores?${qs}`, token, creds),
    creds,
  );
  if (!Array.isArray(rows)) throw new Error('iiko не отдал остатки');
  const out: BalanceItem[] = [];
  for (const r of rows) {
    const amount = Math.round((Number(r.amount) || 0) * 1000) / 1000;
    if (r.product && amount !== 0) out.push({ id: r.product, amount });
  }
  return out;
}

/** Проведение в iiko. Сетевой сбой бросает — исход тогда неизвестен. */
export async function sendInventoryToIiko(
  filialId: number,
  input: { docDate: string; storeId: string; comment: string; items: InvItem[] },
): Promise<InvValidation> {
  const { xml: creds } = await resolveIikoCreds(filialId);
  const xml = buildInventoryXml(input);
  return withIikoSession(async (token) => {
    const res = await iikoPostXmlText('documents/import/incomingInventory', xml, token, creds);
    const parsed = parseValidation(res.text);
    if (res.status >= 400) {
      const plain = res.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
      return { ...parsed, valid: false, error: `iiko вернул ${res.status}${plain ? `: ${plain}` : ''}` };
    }
    return parsed;
  }, creds);
}
