import { getSession } from '@/lib/auth-session';
import { getUserFilialIds } from '@/lib/current-filial';
import { checkAndCountHit } from '@/lib/rate-limit';

/**
 * Доступ к броням.
 *
 * Список и карточки броней содержат имена и телефоны гостей, поэтому читать и
 * править их можно только с сессией и только в своих филиалах. Раньше
 * `/api/bookings` стоял в PUBLIC_API и отдавал всё без входа (CORS *).
 */
export async function getBookingViewer(): Promise<{ filialIds: number[] } | null> {
  const session = await getSession();
  if (!session) return null;
  const filialIds = await getUserFilialIds();
  return { filialIds };
}

export function unauthorized(): Response {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

export function forbiddenFilial(): Response {
  return Response.json({ error: 'Нет доступа к этому филиалу' }, { status: 403 });
}

/**
 * Форма `/booking` открыта без входа намеренно (сотрудники оформляют банкет со
 * смартфона по ссылке). Для анонимной записи:
 *  - только свой сайт: чужой Origin отбиваем (браузерные запросы с других сайтов);
 *  - лимит: не больше 15 броней с одного IP за 5 минут и 100 всего.
 * Счётчик в той же таблице login_attempts, но со своими ключами.
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true; // не браузер или тот же сайт без Origin
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

export async function checkAnonBookingLimit(req: Request): Promise<Response | null> {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
  const verdict = await checkAndCountHit(`booking:${ip}`, 'booking:__global__', { max: 15, globalMax: 100 });
  if (!verdict.allowed) {
    return Response.json(
      { error: `Слишком много броней подряд. Подождите ${Math.ceil(verdict.retryAfterMs / 1000)} сек.` },
      { status: 429 }
    );
  }
  return null;
}
