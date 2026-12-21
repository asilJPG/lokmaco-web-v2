import { describe, it, expect, vi } from 'vitest';
import { handleSsoCode, readSsoConfig, HUB_APP_ID, type SsoDeps } from './hub-sso';

const KEY = 'a'.repeat(64);
const CODE = 'A'.repeat(40) + '_-9';
const owner = { id: 7, tgId: 1, name: 'Владелец', role: 'admin' };

function deps(over: Partial<SsoDeps> = {}, reply?: () => Promise<Response>): SsoDeps & { fetchMock: ReturnType<typeof vi.fn> } {
  const fetchMock = vi.fn(reply ?? (async () => Response.json({ ok: true, app: HUB_APP_ID, sub: 'owner' })));
  return {
    env: { HUB_URL: 'https://hub.example.com', HUB_SSO_KEY: KEY, HUB_USER_ID: '7', NODE_ENV: 'production' },
    fetch: fetchMock as unknown as typeof fetch,
    getUserById: async (id) => (id === 7 ? owner : null),
    getUserFilials: async () => [1, 2],
    getUsablePasskeys: async () => [],
    knownRoles: new Set(['admin', 'director', 'cashier']),
    host: 'lokma.example.com',
    fetchMock,
    ...over,
  };
}

describe('hub sso', () => {
  it('logs the configured owner in and calls the hub exactly once, as specified', async () => {
    const d = deps();
    const r = await handleSsoCode(CODE, d);
    expect(r).toEqual({ ok: true, session: { id: 7, tgId: 1, name: 'Владелец', role: 'admin', filialIds: [1, 2] } });
    expect(d.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = d.fetchMock.mock.calls[0];
    expect(url).toBe('https://hub.example.com/api/sso/exchange');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ app: 'lokma', code: CODE });
    expect(init.redirect).toBe('manual');
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('rejects malformed codes without calling the hub', async () => {
    for (const c of [null, '', 'short', CODE + 'x', 'A'.repeat(42) + '!']) {
      const d = deps();
      expect(await handleSsoCode(c, d)).toEqual({ ok: false, reason: 'bad_request' });
      expect(d.fetchMock).not.toHaveBeenCalled();
    }
  });

  it('rejects a wrong app or sub, or a non-strict ok', async () => {
    for (const body of [{ ok: true, app: 'sklad', sub: 'owner' }, { ok: true, app: 'lokma', sub: 'admin' }, { ok: 'true', app: 'lokma', sub: 'owner' }, {}, null]) {
      const r = await handleSsoCode(CODE, deps({}, async () => Response.json(body)));
      expect(r).toEqual({ ok: false, reason: 'bad_response' });
    }
    expect(await handleSsoCode(CODE, deps({}, async () => new Response('not json', { status: 200 })))).toEqual({ ok: false, reason: 'bad_response' });
  });

  it('a reused or expired code (401) does not log in', async () => {
    const r = await handleSsoCode(CODE, deps({}, async () => new Response('', { status: 401 })));
    expect(r).toEqual({ ok: false, reason: 'hub_rejected' });
  });

  it('hub down: 503, network error, timeout, redirect', async () => {
    expect(await handleSsoCode(CODE, deps({}, async () => new Response('', { status: 503 })))).toEqual({ ok: false, reason: 'hub_unavailable' });
    expect(await handleSsoCode(CODE, deps({}, async () => { throw new TypeError('fetch failed'); }))).toEqual({ ok: false, reason: 'hub_unavailable' });
    expect(await handleSsoCode(CODE, deps({}, async () => { throw new DOMException('timeout', 'TimeoutError'); }))).toEqual({ ok: false, reason: 'hub_unavailable' });
    expect(await handleSsoCode(CODE, deps({}, async () => new Response(null, { status: 302, headers: { Location: 'https://evil.example' } })))).toEqual({ ok: false, reason: 'hub_unavailable' });
  });

  it('missing or invalid settings: no hub call, no login', async () => {
    const bad: Record<string, string | undefined>[] = [
      { HUB_SSO_KEY: KEY, HUB_USER_ID: '7' },
      { HUB_URL: 'https://hub.example.com', HUB_USER_ID: '7' },
      { HUB_URL: 'https://hub.example.com', HUB_SSO_KEY: KEY },
      { HUB_URL: 'http://hub.example.com', HUB_SSO_KEY: KEY, HUB_USER_ID: '7' },
      { HUB_URL: 'https://hub.example.com/path', HUB_SSO_KEY: KEY, HUB_USER_ID: '7' },
      { HUB_URL: 'https://hub.example.com', HUB_SSO_KEY: 'A'.repeat(64), HUB_USER_ID: '7' },
      { HUB_URL: 'https://hub.example.com', HUB_SSO_KEY: KEY, HUB_USER_ID: 'admin' },
    ];
    for (const env of bad) {
      const d = deps({ env: { ...env, NODE_ENV: 'production' } });
      expect(await handleSsoCode(CODE, d)).toEqual({ ok: false, reason: 'not_configured' });
      expect(d.fetchMock).not.toHaveBeenCalled();
    }
    expect(readSsoConfig({ HUB_URL: 'https://hub.example.com/', HUB_SSO_KEY: KEY, HUB_USER_ID: '7' })?.hubUrl).toBe('https://hub.example.com');
  });

  it('deleted or disabled account, or second factor required: no login', async () => {
    expect(await handleSsoCode(CODE, deps({ getUserById: async () => null }))).toEqual({ ok: false, reason: 'user_unavailable' });
    expect(await handleSsoCode(CODE, deps({ getUserById: async () => ({ ...owner, role: '' }) }))).toEqual({ ok: false, reason: 'user_unavailable' });
    expect(await handleSsoCode(CODE, deps({ getUserById: async () => ({ ...owner, role: 'blocked' }) }))).toEqual({ ok: false, reason: 'user_unavailable' });
    const director = { ...owner, role: 'director' };
    expect(await handleSsoCode(CODE, deps({ getUserById: async () => director, getUsablePasskeys: async () => [{}] }))).toEqual({ ok: false, reason: 'second_factor' });
    expect((await handleSsoCode(CODE, deps({ getUserById: async () => director }))).ok).toBe(true);
  });
});
