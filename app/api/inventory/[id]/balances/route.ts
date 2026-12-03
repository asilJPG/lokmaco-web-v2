import { db, schema } from '@/db/client';
import { isIsoDate } from '@/lib/inventory';
import { detailsOf, getInvActor, getStoreBalances, parseInvId, rowFilter, visibleTo } from '@/lib/inventory-server';

export const dynamic = 'force-dynamic';

/**
 * Учётные остатки склада этой инвентаризации — только ненулевые позиции.
 * `?date=` — дата, которую в черновике только что поменяли и ещё не сохранили.
 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const actor = await getInvActor();
  if (actor instanceof Response) return actor;
  // Складовщику остатки не отдаём вообще — пересчёт вслепую.
  if (!actor.canSeeBalances) return Response.json({ items: [], blind: true });
  const id = parseInvId(params.id);
  if (!id) return Response.json({ error: 'Инвентаризация не найдена' }, { status: 404 });

  const [row] = await db.select().from(schema.botActions).where(rowFilter(actor, id)).limit(1);
  if (!row) return Response.json({ error: 'Инвентаризация не найдена' }, { status: 404 });
  const d = detailsOf(row);
  if (!visibleTo(actor, d)) return Response.json({ error: 'Инвентаризация не найдена' }, { status: 404 });

  const asked = new URL(req.url).searchParams.get('date');
  const date = isIsoDate(asked) ? asked : d.doc_date;
  try {
    const items = await getStoreBalances(row.filialId, d.store_id, date);
    return Response.json({ items, date });
  } catch (e) {
    return Response.json({ items: [], error: e instanceof Error ? e.message : 'iiko не ответил' });
  }
}
