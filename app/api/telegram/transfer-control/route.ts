import { getSession } from '@/lib/auth-session';
import { canAccess } from '@/lib/access';
import { getUserPermissions } from '@/lib/user-permissions';
import { sendTransferControlDigest } from '@/lib/transfer-control-digest';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Вечерняя сводка контроля основного склада. Вход — планировщик Vercel
 * (`Authorization: Bearer <CRON_SECRET>`) или админ вручную. Ручка вне
 * middleware (PUBLIC_API), поэтому защиту проверяем сами.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const fromCron = !!secret && (req.headers.get('authorization') || '') === `Bearer ${secret}`;
  if (!fromCron) {
    const session = await getSession();
    if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (!canAccess(session.role, 'warehouseControl', await getUserPermissions(session.id))) {
      return Response.json({ error: 'Нет доступа' }, { status: 403 });
    }
  }
  try {
    return Response.json({ ok: true, ...(await sendTransferControlDigest()) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}

export const POST = GET;
