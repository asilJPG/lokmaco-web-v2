import { and, inArray } from 'drizzle-orm';
import { db, schema } from '@/db/client';
import { requireSession } from '@/lib/auth-session';
import { canAccess } from '@/lib/access';
import { getCurrentFilialIds } from '@/lib/current-filial';
import { isIsoDate } from '@/lib/inventory';
import { DRAFT_TYPE, SENT_TYPE, detailsOf, getStoreBalances } from '@/lib/inventory-server';
import { findFixPlan, type FixLine } from '@/lib/inventory-fix';
import { tashkentDate } from '@/lib/tashkent';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);

/**
 * Фикс инвентаризации: по пересчётам сайта за период ищем товар, у которого на
 * Основном складе (у смесей — на Заготовочном цехе) недостача, а на других
 * складах такой же излишек, и наоборот. Только чтение — в iiko ничего не пишем.
 *
 * Разница строки = факт − книжный остаток. У проведённых книжный остаток
 * сохранён из ответа iiko; у черновиков и старых записей без него берём остаток
 * склада на конец даты документа — на этот момент iiko и проводит документ.
 */
export async function GET(req: Request) {
  const session = await requireSession();
  if (!canAccess(session.role, 'reconciliation')) {
    return Response.json({ error: 'Доступ только для администратора' }, { status: 403 });
  }
  const filialIds = await getCurrentFilialIds();
  if (filialIds.length === 0) return Response.json({ groups: [], inventories: [], warnings: [] });

  const sp = new URL(req.url).searchParams;
  const today = tashkentDate();
  const to = isIsoDate(sp.get('to')) ? sp.get('to')! : today;
  const from = isIsoDate(sp.get('from')) ? sp.get('from')! : addDays(to, -7);
  if (from > to) return Response.json({ error: 'Дата «с» позже даты «по»' }, { status: 400 });
  if (Date.parse(to) - Date.parse(from) > 62 * 86400_000) {
    return Response.json({ error: 'Период не больше двух месяцев' }, { status: 400 });
  }

  const rows = await db.select().from(schema.botActions).where(and(
    inArray(schema.botActions.filialId, filialIds),
    inArray(schema.botActions.actionType, [DRAFT_TYPE, SENT_TYPE]),
  ));

  const warnings: string[] = [];
  const balanceCache = new Map<string, Promise<Map<string, number> | null>>();
  const bookOf = (filialId: number, storeId: string, date: string) => {
    const key = `${filialId}|${storeId}|${date}`;
    let p = balanceCache.get(key);
    if (!p) {
      p = getStoreBalances(filialId, storeId, date)
        .then((list) => new Map(list.map((b) => [b.id, b.amount])))
        .catch(() => null);
      balanceCache.set(key, p);
    }
    return p;
  };

  const lines: FixLine[] = [];
  const inventories: { id: number; store: string; date: string; status: string; counted: number }[] = [];
  for (const row of rows) {
    const d = detailsOf(row);
    if (d.deleted_at || !d.store_id || d.doc_date < from || d.doc_date > to) continue;
    const counted = d.items.filter((it) => it.quantity !== null);
    if (counted.length === 0) continue;
    inventories.push({ id: row.id, store: d.store_name, date: d.doc_date, status: d.status, counted: counted.length });

    const needLive = counted.some((it) => typeof it.book !== 'number');
    const live = needLive ? await bookOf(row.filialId, d.store_id, d.doc_date) : null;
    if (needLive && !live) {
      warnings.push(`Остатки склада «${d.store_name}» на ${d.doc_date} не загрузились — его черновик не учтён.`);
      continue;
    }
    for (const it of counted) {
      const book = typeof it.book === 'number' ? it.book : live!.get(it.product_id) ?? 0;
      lines.push({
        store: { id: d.store_id, name: d.store_name },
        doc_id: row.id,
        doc_date: d.doc_date,
        product_id: it.product_id,
        product_name: it.product_name,
        unit: it.unit,
        diff: Math.round((it.quantity! - book) * 1000) / 1000,
      });
    }
  }
  inventories.sort((a, b) => b.date.localeCompare(a.date) || a.store.localeCompare(b.store, 'ru'));
  if (!inventories.some((i) => /основной/i.test(i.store))) {
    warnings.push('За период нет пересчёта Основного склада — сверять не с чем.');
  }

  return Response.json({ from, to, groups: findFixPlan(lines), inventories, warnings });
}
