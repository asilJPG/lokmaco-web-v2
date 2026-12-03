import { eq } from 'drizzle-orm';
import { db, schema } from '@/db/client';
import { applyOps, isIsoDate, parseOps, type InvDetails } from '@/lib/inventory';
import { detailsOf, docJson, getInvActor, parseInvId as parseId, rowFilter, visibleTo } from '@/lib/inventory-server';
import { tashkentDate } from '@/lib/tashkent';

export const dynamic = 'force-dynamic';

const NOT_FOUND = () => Response.json({ error: 'Инвентаризация не найдена' }, { status: 404 });

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const actor = await getInvActor();
  if (actor instanceof Response) return actor;
  const id = parseId(params.id);
  if (!id) return NOT_FOUND();

  const [row] = await db.select().from(schema.botActions).where(rowFilter(actor, id)).limit(1);
  if (!row) return NOT_FOUND();
  const d = detailsOf(row);
  if (!visibleTo(actor, d)) return NOT_FOUND();
  return Response.json({ doc: docJson(row, d, actor) });
}

/**
 * Сохранение черновика операциями над строками, а не всем документом целиком:
 * склад считают вдвоём с двух телефонов, и «последний записал — тот и прав» на
 * целом документе стирал бы чужие строки. Строка блокируется на время правки.
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const actor = await getInvActor();
  if (actor instanceof Response) return actor;
  const id = parseId(params.id);
  if (!id) return NOT_FOUND();

  const b = await req.json().catch(() => ({}));
  const ops = parseOps(b.ops);
  const today = tashkentDate();
  if (b.doc_date !== undefined && (!isIsoDate(b.doc_date) || b.doc_date > today)) {
    return Response.json({ error: 'Неверная дата документа' }, { status: 400 });
  }

  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.botActions).where(rowFilter(actor, id)).limit(1).for('update');
    if (!row) return NOT_FOUND();
    const d = detailsOf(row);
    if (!visibleTo(actor, d)) return NOT_FOUND();
    if (d.status !== 'draft') {
      return Response.json({ error: 'Инвентаризация уже проведена — менять нельзя', doc: docJson(row, d, actor) }, { status: 409 });
    }

    const now = new Date().toISOString();
    const next: InvDetails = {
      ...d,
      items: applyOps(d.items, ops, actor.name, now),
      comment: typeof b.comment === 'string' ? b.comment.slice(0, 1000) : d.comment,
      doc_date: b.doc_date ?? d.doc_date,
      updated_at: now,
      updated_by: actor.name,
    };
    await tx.update(schema.botActions).set({ details: next }).where(eq(schema.botActions.id, row.id));
    return Response.json({ doc: docJson(row, next, actor) });
  });
}

/** Удалить можно только черновик; проведённый документ живёт в iiko. */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const actor = await getInvActor();
  if (actor instanceof Response) return actor;
  const id = parseId(params.id);
  if (!id) return NOT_FOUND();

  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.botActions).where(rowFilter(actor, id)).limit(1).for('update');
    if (!row) return NOT_FOUND();
    const d = detailsOf(row);
    if (!visibleTo(actor, d)) return NOT_FOUND();
    if (d.status !== 'draft') {
      return Response.json({ error: 'Удалить можно только черновик' }, { status: 409 });
    }
    if (!actor.canManageAll && d.created_by !== actor.name) {
      return Response.json({ error: 'Удалить черновик может тот, кто его создал, или администратор' }, { status: 403 });
    }
    const next: InvDetails = { ...d, deleted_at: new Date().toISOString(), deleted_by: actor.name };
    await tx.update(schema.botActions).set({ details: next }).where(eq(schema.botActions.id, row.id));
    return Response.json({ success: true });
  });
}
