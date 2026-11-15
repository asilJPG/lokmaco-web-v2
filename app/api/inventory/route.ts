import { desc } from 'drizzle-orm';
import { db, schema } from '@/db/client';
import { isIsoDate, summarize, type InvDetails } from '@/lib/inventory';
import { DRAFT_TYPE, canSeeStore, detailsOf, getInvActor, rowFilter, visibleTo } from '@/lib/inventory-server';
import { tashkentDate } from '@/lib/tashkent';

export const dynamic = 'force-dynamic';

/** Список: черновики и проведённые. Строки не отдаём — только счётчики. */
export async function GET() {
  const actor = await getInvActor();
  if (actor instanceof Response) return actor;

  const rows = await db
    .select()
    .from(schema.botActions)
    .where(rowFilter(actor))
    .orderBy(desc(schema.botActions.createdAt))
    .limit(300);

  const list = [];
  for (const row of rows) {
    const d = detailsOf(row);
    if (!visibleTo(actor, d)) continue;
    list.push({
      id: row.id,
      status: d.status,
      document_number: row.documentNumber,
      store_id: d.store_id,
      store_name: d.store_name,
      doc_date: d.doc_date,
      ...summarize(d.items),
      created_by: d.created_by,
      updated_at: d.updated_at,
      updated_by: d.updated_by,
      sent_at: d.sent_at,
      sent_by: d.sent_by,
      last_error: d.last_error,
    });
  }
  return Response.json({ items: list });
}

/** Новый черновик: склад и дата документа. Товары добавляются уже в нём. */
export async function POST(req: Request) {
  const actor = await getInvActor();
  if (actor instanceof Response) return actor;

  const b = await req.json().catch(() => ({}));
  const storeId = typeof b.store_id === 'string' ? b.store_id.trim() : '';
  const storeName = typeof b.store_name === 'string' ? b.store_name.trim().slice(0, 200) : '';
  if (!storeId) return Response.json({ error: 'Выбери склад' }, { status: 400 });
  if (!canSeeStore(actor, storeId)) {
    return Response.json({ error: 'Вы можете проводить инвентаризацию только на своем складе' }, { status: 403 });
  }
  const today = tashkentDate();
  const docDate = isIsoDate(b.doc_date) ? b.doc_date : today;
  if (docDate > today) return Response.json({ error: 'Дата не может быть из будущего' }, { status: 400 });

  const now = new Date().toISOString();
  const details: InvDetails = {
    status: 'draft',
    store_id: storeId,
    store_name: storeName,
    doc_date: docDate,
    comment: '',
    items: [],
    created_by: actor.name,
    updated_at: now,
    updated_by: actor.name,
  };
  const [row] = await db.insert(schema.botActions).values({
    // Справочник складов на странице тоже берётся по первому филиалу.
    filialId: actor.filialIds[0],
    tgId: actor.tgId,
    userName: actor.name,
    actionType: DRAFT_TYPE,
    details,
  }).returning({ id: schema.botActions.id });

  return Response.json({ id: row.id });
}
