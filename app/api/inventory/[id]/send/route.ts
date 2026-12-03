import { eq } from 'drizzle-orm';
import { db, schema } from '@/db/client';
import type { InvDetails } from '@/lib/inventory';
import {
  SENT_TYPE, detailsOf, docJson, getInvActor, parseInvId, rowFilter, sendInventoryToIiko, visibleTo,
} from '@/lib/inventory-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Сколько ждём ответа прошлой отправки, прежде чем разрешить повтор. */
const SENDING_STALE_MS = 2 * 60_000;

/**
 * Провести черновик в iiko.
 *
 * Три шага: под блокировкой строки помечаем «отправляется» → идём в iiko →
 * записываем исход. Пометка нужна от двойного нажатия и от второго телефона:
 * документ в iiko — это корректировка остатков, дубль удвоил бы её.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const actor = await getInvActor();
  if (actor instanceof Response) return actor;
  const id = parseInvId(params.id);
  if (!id) return Response.json({ error: 'Инвентаризация не найдена' }, { status: 404 });
  const b = await req.json().catch(() => ({}));

  const claimed = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.botActions).where(rowFilter(actor, id)).limit(1).for('update');
    if (!row) return Response.json({ error: 'Инвентаризация не найдена' }, { status: 404 });
    const d = detailsOf(row);
    if (!visibleTo(actor, d)) return Response.json({ error: 'Инвентаризация не найдена' }, { status: 404 });
    if (d.status === 'sent') {
      return Response.json({ error: 'Уже проведена', doc: docJson(row, d, actor) }, { status: 409 });
    }
    if (d.status === 'sending') {
      const age = Date.now() - Date.parse(d.sending_at || '');
      // Свежая отправка ещё идёт. Старая — исход неизвестен (iiko не ответил):
      // повтор только осознанно, после проверки документа в самом iiko.
      if (!(age > SENDING_STALE_MS && b.force === true)) {
        return Response.json({ error: 'Документ уже отправляется', doc: docJson(row, d, actor) }, { status: 409 });
      }
    }
    const counted = d.items.filter((it) => it.quantity !== null);
    if (counted.length === 0) {
      return Response.json({ error: 'Нет ни одной посчитанной позиции' }, { status: 400 });
    }
    const next: InvDetails = { ...d, status: 'sending', sending_at: new Date().toISOString(), last_error: null };
    await tx.update(schema.botActions).set({ details: next }).where(eq(schema.botActions.id, row.id));
    return { row, details: next, counted };
  });
  if (claimed instanceof Response) return claimed;
  const { row, details, counted } = claimed;

  let result;
  try {
    result = await sendInventoryToIiko(row.filialId, {
      docDate: details.doc_date,
      storeId: details.store_id,
      comment: [details.comment, `Инвентаризация с сайта · ${actor.name}`].filter(Boolean).join(' · '),
      items: counted,
    });
  } catch (e) {
    // Таймаут или обрыв: документ мог и создаться. Оставляем «отправляется»,
    // чтобы повтор не случился сам собой.
    const failed: InvDetails = { ...details, last_error: `iiko не ответил: ${e instanceof Error ? e.message : 'сбой сети'}` };
    await db.update(schema.botActions).set({ details: failed }).where(eq(schema.botActions.id, row.id));
    return Response.json({ error: failed.last_error, doc: docJson(row, failed, actor) }, { status: 504 });
  }

  if (!result.valid) {
    const back: InvDetails = { ...details, status: 'draft', sending_at: null, last_error: result.error };
    await db.update(schema.botActions).set({ details: back }).where(eq(schema.botActions.id, row.id));
    return Response.json({ error: result.error || 'iiko отклонил документ', doc: docJson(row, back, actor) }, { status: 502 });
  }

  const now = new Date().toISOString();
  const sent: InvDetails = {
    ...details,
    status: 'sent',
    sending_at: null,
    last_error: null,
    sent_at: now,
    sent_by: actor.name,
    updated_at: now,
    updated_by: actor.name,
    skipped: details.items.length - counted.length,
    items: counted.map((it) => ({ ...it, book: result.expected.get(it.product_id) ?? null })),
  };
  const documentNumber = result.documentNumber || 'Автоматический';
  try {
    await db.update(schema.botActions)
      .set({ actionType: SENT_TYPE, documentNumber, userName: actor.name, details: sent })
      .where(eq(schema.botActions.id, row.id));
  } catch (e) {
    // Документ в iiko уже есть — ошибку базы наружу отдавать нельзя, иначе
    // нажмут ещё раз. Черновик останется «отправляется» и сам не уйдёт.
    console.error('[inventory] документ в iiko создан, но запись не обновлена', documentNumber, e);
  }
  return Response.json({ success: true, documentNumber, doc: docJson({ ...row, actionType: SENT_TYPE, documentNumber }, sent, actor) });
}
