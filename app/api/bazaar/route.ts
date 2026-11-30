import { requireSession } from '@/lib/auth-session';
import { getCurrentFilialIds } from '@/lib/current-filial';
import { db, schema } from '@/db/client';
import { and, eq, sql } from 'drizzle-orm';
import { canAccess } from '@/lib/access';
import { getUserPermissions } from '@/lib/user-permissions';
import { computeWindows, isBazaarExpense, toTashkentDate } from '@/lib/bazaar';
import type { InvoiceEntry } from '@/lib/bazaar';
import { fetchIikoCashInvoices } from '@/lib/bazaar-iiko';
import { todayTashkent } from '@/lib/period';

export const dynamic = 'force-dynamic';

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
}

type Details = Record<string, unknown>;

export async function GET() {
  const session = await requireSession();
  const permissions = await getUserPermissions(session.id);
  if (!canAccess(session.role, 'bazaar', permissions)) {
    return Response.json({ error: 'Нет доступа' }, { status: 403 });
  }

  const filialIds = await getCurrentFilialIds();
  if (filialIds.length === 0) {
    return Response.json({ error: 'Нет филиала' }, { status: 400 });
  }
  if (filialIds.length > 1) {
    return Response.json({
      multipleFilials: true,
      error: 'Выберите конкретный филиал в меню сверху: сверка закупа ведётся отдельно по каждому заведению',
      windows: [],
      marks: [],
    });
  }

  const filialId = filialIds[0];

  const marks = await db
    .select()
    .from(schema.botActions)
    .where(and(
      eq(schema.botActions.filialId, filialId),
      eq(schema.botActions.actionType, 'bazaar_balance'),
    ));

  const activeCounts = marks
    .filter(r => {
      const d = (r.details || {}) as Details;
      return !d.deleted_at;
    })
    .map(r => {
      const d = (r.details || {}) as Details;
      return {
        id: r.id,
        date: String(d.date || ''),
        leftover: num(d.leftover),
        repaid: num(d.repaid),
        comment: String(d.comment || ''),
        by: r.userName || '',
      };
    });

  // Дедуплицируем по дате — если на одну дату несколько записей, берём последнюю
  const byDate = new Map<string, typeof activeCounts[0]>();
  for (const c of activeCounts) {
    if (!c.date) continue;
    const prev = byDate.get(c.date);
    if (!prev || c.id > prev.id) byDate.set(c.date, c);
  }
  const uniqueCounts = Array.from(byDate.values());

  const allDates = uniqueCounts.map(c => c.date).filter(Boolean);
  if (allDates.length < 2) {
    return Response.json({
      windows: [],
      marks: uniqueCounts.sort((a, b) => b.date.localeCompare(a.date)),
    });
  }

  const sortedDates = [...allDates].sort();
  const minDate = sortedDates[0];
  const maxDate = sortedDates[sortedDates.length - 1];

  const cashRows = await db
    .select()
    .from(schema.botActions)
    .where(and(
      eq(schema.botActions.filialId, filialId),
      eq(schema.botActions.actionType, 'cash'),
      sql`coalesce(${schema.botActions.details}->>'selected_date', to_char(${schema.botActions.createdAt} at time zone 'Asia/Tashkent', 'YYYY-MM-DD')) >= (${minDate}::date - interval '2 days')::text`,
      sql`coalesce(${schema.botActions.details}->>'selected_date', to_char(${schema.botActions.createdAt} at time zone 'Asia/Tashkent', 'YYYY-MM-DD')) <= ${maxDate}`,
    ));

  const given: { date: string; amount: number; name: string }[] = [];
  for (const row of cashRows) {
    const d = (row.details || {}) as Details;
    const shiftDate = String(d.selected_date || '') || toTashkentDate(row.createdAt);
    const expenses = Array.isArray(d.expenses) ? d.expenses : [];
    for (const e of expenses) {
      if (isBazaarExpense(String(e.name || ''))) {
        given.push({ date: shiftDate, amount: num(e.amount), name: String(e.name) });
      }
    }
  }

  // Накладные берём напрямую из iiko (источник правды), а не из наших
  // TG-записей: отредактированную внутри iiko накладную наша база не увидит.
  const invoices: InvoiceEntry[] = [];
  let iikoError: string | null = null;
  try {
    const iikoInvoices = await fetchIikoCashInvoices(filialId, minDate, maxDate);
    for (const inv of iikoInvoices) {
      invoices.push({ date: inv.date, total: inv.total, document: inv.document });
    }
  } catch (e) {
    iikoError = e instanceof Error ? e.message : 'Ошибка связи с iiko';
  }

  const windows = iikoError ? [] : computeWindows(uniqueCounts, given, invoices);

  return Response.json({
    windows,
    marks: uniqueCounts.sort((a, b) => b.date.localeCompare(a.date)),
    iikoError,
  });
}

export async function POST(req: Request) {
  const session = await requireSession();
  const permissions = await getUserPermissions(session.id);
  if (!canAccess(session.role, 'bazaar', permissions)) {
    return Response.json({ error: 'Нет доступа' }, { status: 403 });
  }

  const filialIds = await getCurrentFilialIds();
  if (filialIds.length === 0 || filialIds.length > 1) {
    return Response.json({ error: 'Выберите один филиал' }, { status: 400 });
  }

  const body = await req.json();
  const date = String(body.date || '').trim();
  const leftover = num(body.leftover);
  const repaid = num(body.repaid);
  const comment = String(body.comment || '').trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return Response.json({ error: 'Неверная дата' }, { status: 400 });
  }
  if (date > todayTashkent()) {
    return Response.json({ error: 'Дата не может быть из будущего' }, { status: 400 });
  }
  if (leftover < 0) {
    return Response.json({ error: 'Остаток не может быть отрицательным' }, { status: 400 });
  }
  if (repaid < 0) {
    return Response.json({ error: 'Погашение долга не может быть отрицательным' }, { status: 400 });
  }

  const filialId = filialIds[0];

  const [existing] = await db
    .select()
    .from(schema.botActions)
    .where(and(
      eq(schema.botActions.filialId, filialId),
      eq(schema.botActions.actionType, 'bazaar_balance'),
      eq(schema.botActions.documentNumber, date),
    ))
    .limit(1);

  if (existing) {
    const prev = (existing.details || {}) as Details;
    await db.update(schema.botActions)
      .set({
        details: {
          ...prev,
          date,
          leftover,
          repaid,
          comment: comment || prev.comment || '',
          deleted_at: null,
          deleted_by: null,
          edited_by: session.name,
          edited_at: new Date().toISOString(),
        },
        userName: session.name,
      })
      .where(eq(schema.botActions.id, existing.id));

    return Response.json({ success: true, updated: true, id: existing.id });
  }

  const [row] = await db.insert(schema.botActions).values({
    filialId,
    tgId: null,
    userName: session.name,
    actionType: 'bazaar_balance',
    documentNumber: date,
    details: { date, leftover, repaid, comment },
  }).returning({ id: schema.botActions.id });

  return Response.json({ success: true, id: row.id });
}
