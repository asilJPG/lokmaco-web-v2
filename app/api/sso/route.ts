import { NextResponse } from 'next/server';
import { setSessionCookie, clearSessionCookie } from '@/lib/auth-session';
import { knownRoles } from '@/lib/access';
import { getUserById, getUserFilials, getUsablePasskeys, updateLastLogin } from '@/lib/users';
import { handleSsoCode, type SsoFailure } from '@/lib/hub-sso';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

/**
 * Вход из Lokma Hub: GET /api/sso?code=<43 символа>.
 * Путь открыт в middleware (PUBLIC_API) — защита в обмене кода у хаба
 * (lib/hub-sso.ts). Код не логируем и сразу убираем из адресной строки
 * редиректом 303: на кабинет при успехе, на /sso-error при отказе.
 */
function redirect(req: Request, path: string): NextResponse {
  const res = NextResponse.redirect(new URL(path, req.url), 303);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('Referrer-Policy', 'no-referrer');
  return res;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  // Ровно один параметр — code. Всё остальное (id, роль, адрес возврата) не принимаем.
  const keys = [...url.searchParams.keys()];
  const code = keys.length === 1 && keys[0] === 'code' ? url.searchParams.get('code') : null;
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || url.host;

  let result: Awaited<ReturnType<typeof handleSsoCode>>;
  try {
    result = await handleSsoCode(code, {
      env: process.env,
      fetch,
      getUserById,
      getUserFilials,
      getUsablePasskeys,
      knownRoles: knownRoles(),
      host,
    });
  } catch {
    result = { ok: false, reason: 'user_unavailable' };
  }

  if (!result.ok) {
    // Чужая сессия в этом браузере не должна открыться «вместо» владельца.
    clearSessionCookie();
    console.warn('[sso] отказ:', result.reason);
    return redirect(req, `/sso-error?reason=${result.reason satisfies SsoFailure}`);
  }

  await setSessionCookie(result.session);
  await updateLastLogin(result.session.id, 'hub_sso').catch(() => {});
  return redirect(req, '/dashboard');
}
