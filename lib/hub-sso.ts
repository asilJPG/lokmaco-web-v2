/**
 * Единый вход из Lokma Hub.
 *
 * Хаб редиректит браузер на `/api/sso?code=…`. Код одноразовый (60 сек) и сам
 * по себе ничего не значит: сервер сайта меняет его у хаба на подтверждение
 * `{ok, app, sub:"owner"}`, а пользователя берёт только из своей настройки
 * HUB_USER_ID. Ни ID, ни роль, ни адрес хаба из запроса не принимаются.
 *
 * ⚠️ Код — секрет на 60 секунд: не логировать, не класть в аналитику, не
 * держать в адресной строке после обработки.
 *
 * Логика вынесена из роута и получает зависимости параметром — так её можно
 * проверить тестами без сети и базы.
 */

/** ID этого сайта в хабе. Зафиксирован в коде, из окружения не берётся. */
export const HUB_APP_ID = 'lokma';

export const SSO_CODE_RE = /^[A-Za-z0-9_-]{43}$/;
const KEY_RE = /^[0-9a-f]{64}$/;
const EXCHANGE_TIMEOUT_MS = 8000;

export type SsoFailure =
  | 'bad_request'      // нет кода или он не того вида
  | 'not_configured'   // нет/битые HUB_URL, HUB_SSO_KEY, HUB_USER_ID
  | 'hub_rejected'     // 401: код неверный, просрочен или уже использован
  | 'hub_unavailable'  // 503, таймаут, сеть, редирект
  | 'bad_response'     // ответ хаба не совпал с контрактом
  | 'user_unavailable' // пользователь удалён или роль неизвестна
  | 'second_factor';   // политика сайта требует Face ID / Touch ID

export type SsoConfig = { hubUrl: string; key: string; userId: number };

export type SsoUser = { id: number; tgId: number | null; name: string; role: string };

export type SsoDeps = {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  getUserById: (id: number) => Promise<SsoUser | null>;
  getUserFilials: (id: number) => Promise<number[]>;
  /** Ключи Face ID / Touch ID, которыми пользователь может войти на этом домене. */
  getUsablePasskeys: (id: number, rpId: string) => Promise<unknown[]>;
  /** Роли, которые сайт знает. Неизвестная (в т.ч. пустая) = доступ отозван. */
  knownRoles: Set<string>;
  host: string;
};

export type SsoResult =
  | { ok: true; session: { id: number; tgId: number | null; name: string; role: string; filialIds: number[] } }
  | { ok: false; reason: SsoFailure };

const clean = (v: string | undefined) => String(v ?? '').trim().replace(/^["']|["']$/g, '');

/** Настройка с сервера. Любая неточность — «не настроено», а не попытка угадать. */
export function readSsoConfig(env: Record<string, string | undefined>): SsoConfig | null {
  const rawUrl = clean(env.HUB_URL);
  const key = clean(env.HUB_SSO_KEY);
  const rawId = clean(env.HUB_USER_ID);
  if (!rawUrl || !KEY_RE.test(key) || !/^[1-9]\d{0,9}$/.test(rawId)) return null;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  // Только origin: без пути, параметров и логина в адресе.
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const httpsOk = url.protocol === 'https:' || (local && url.protocol === 'http:' && env.NODE_ENV !== 'production');
  if (!httpsOk || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;

  return { hubUrl: url.origin, key, userId: Number(rawId) };
}

/** Обмен кода у хаба: один POST, без редиректов, кэша и повторов, 8 секунд. */
async function exchange(cfg: SsoConfig, code: string, f: typeof fetch): Promise<{ ok: true } | { ok: false; reason: SsoFailure }> {
  let res: Response;
  try {
    res = await f(`${cfg.hubUrl}/api/sso/exchange`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ app: HUB_APP_ID, code }),
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: 'hub_unavailable' };
  }
  if (res.status === 401) return { ok: false, reason: 'hub_rejected' };
  if (res.status !== 200) return { ok: false, reason: res.status >= 500 || (res.status >= 300 && res.status < 400) || res.status === 0 ? 'hub_unavailable' : 'bad_response' };

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, reason: 'bad_response' };
  }
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || b.ok !== true || b.app !== HUB_APP_ID || b.sub !== 'owner') {
    return { ok: false, reason: 'bad_response' };
  }
  return { ok: true };
}

export async function handleSsoCode(code: string | null, deps: SsoDeps): Promise<SsoResult> {
  if (!code || !SSO_CODE_RE.test(code)) return { ok: false, reason: 'bad_request' };

  const cfg = readSsoConfig(deps.env);
  if (!cfg) return { ok: false, reason: 'not_configured' };

  const ex = await exchange(cfg, code, deps.fetch);
  if (!ex.ok) return ex;

  // Пользователь — только из настройки сервера. Никаких «первый админ» и
  // никакого создания: если записи нет, вход не состоится.
  const user = await deps.getUserById(cfg.userId);
  if (!user) return { ok: false, reason: 'user_unavailable' };
  const role = (user.role || '').split(':')[0];
  if (!deps.knownRoles.has(role)) return { ok: false, reason: 'user_unavailable' };

  // Политика сайта: директор с ключом Face ID / Touch ID на этом домене входит
  // только по ключу (так же отказывает и вход по паролю). Хаб её не обходит.
  if (role === 'director') {
    const keys = await deps.getUsablePasskeys(user.id, deps.host.split(':')[0]);
    if (keys.length > 0) return { ok: false, reason: 'second_factor' };
  }

  const filialIds = await deps.getUserFilials(user.id);
  return { ok: true, session: { id: user.id, tgId: user.tgId, name: user.name, role: user.role, filialIds } };
}
