import { withIikoWebSession, iikoWebFetch } from '@/lib/iiko-web';
import { requireSession } from '@/lib/auth-session';
import { canAccess } from '@/lib/access';
import { getUserPermissions } from '@/lib/user-permissions';
import { getCurrentFilialIds } from '@/lib/current-filial';
import { resolveIikoCreds } from '@/lib/filial-iiko';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await requireSession();
  if (!canAccess(session.role, 'balances', await getUserPermissions(session.id))) {
    return Response.json({ error: 'Нет доступа', balances: [] }, { status: 403 });
  }
  const ids = await getCurrentFilialIds();
  if (ids.length === 0) return Response.json({ balances: [] });
  const { web: creds } = await resolveIikoCreds(ids[0]);

  try {
    const data = await withIikoWebSession(async (cookies, url) => {
      const res = await iikoWebFetch(`${url}/api/lite-stock/store-balance?limit=10000&offset=0`, { cookies });
      if (!res.ok) throw new Error(`Stock API: ${res.status}`);
      return res.json();
    }, creds);
    return Response.json(data);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'iiko failed', balances: [] }, { status: 200 });
  }
}
