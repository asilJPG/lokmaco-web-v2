import { canAccess } from '@/lib/access';
import { requireSession } from '@/lib/auth-session';
import { getCurrentFilialIds } from '@/lib/current-filial';
import { getUserPermissions } from '@/lib/user-permissions';
import { getCashAudit } from '@/lib/cash-audit-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_DAYS = 62;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!canAccess(session.role, 'analytics.cashAudit', await getUserPermissions(session.id))) {
    return Response.json({ error: 'Доступ запрещен для вашей роли' }, { status: 403 });
  }
  const ids = await getCurrentFilialIds();
  if (ids.length !== 1) return Response.json({ error: 'Выберите один филиал' }, { status: 400 });

  const sp = new URL(req.url).searchParams;
  const from = sp.get('from');
  const to = sp.get('to');
  if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return Response.json({ error: 'from, to required' }, { status: 400 });
  }
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (days < 0 || days > MAX_DAYS) return Response.json({ error: `Период — до ${MAX_DAYS} дней` }, { status: 400 });

  try {
    return Response.json({ data: await getCashAudit(ids[0], from, to) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 502 });
  }
}
