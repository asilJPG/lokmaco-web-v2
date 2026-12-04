import { requireSession } from '@/lib/auth-session';
import { canAccess } from '@/lib/access';
import { getUserPermissions } from '@/lib/user-permissions';
import { getCurrentFilialIds } from '@/lib/current-filial';
import { isIsoDate } from '@/lib/inventory';
import { buildControlReport } from '@/lib/transfer-control-server';

export const dynamic = 'force-dynamic';

const today = (offset = 0) => new Date(Date.now() + 5 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);

export async function GET(req: Request) {
  const session = await requireSession();
  if (!canAccess(session.role, 'warehouseControl', await getUserPermissions(session.id))) {
    return Response.json({ error: 'Нет доступа' }, { status: 403 });
  }
  const ids = await getCurrentFilialIds();
  if (ids.length !== 1) {
    return Response.json({ error: 'Выберите конкретный филиал в меню сверху' }, { status: 400 });
  }
  const sp = new URL(req.url).searchParams;
  const from = isIsoDate(sp.get('from')) ? sp.get('from')! : today(-1);
  const to = isIsoDate(sp.get('to')) ? sp.get('to')! : today();
  if (from > to) return Response.json({ error: 'Дата «с» позже даты «по»' }, { status: 400 });
  if (Date.parse(to) - Date.parse(from) > 31 * 86400_000) {
    return Response.json({ error: 'Период не больше 31 дня' }, { status: 400 });
  }
  try {
    return Response.json(await buildControlReport(ids[0], from, to));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'iiko не ответил' }, { status: 502 });
  }
}
