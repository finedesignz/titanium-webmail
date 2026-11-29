// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The proxy gate: upstream admin, setup, impersonate and password routes are a
// neutral 404 on every host; a login-kind host is redirected to the control
// plane for every path; an unknown host, an unreachable resolver or an unknown
// kind never renders fork UI. The control plane is a fetch stub.

vi.mock('@/lib/logger', () => ({
  configureLogger: vi.fn(),
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    get: vi.fn((_key: string, fallback: unknown) => fallback),
    getPolicy: vi.fn(() => ({ features: { pluginsEnabled: false } })),
  },
}));
vi.mock('@/lib/setup/state', () => ({ detectSetupState: vi.fn(() => 'configured') }));
vi.mock('@/lib/admin/csp-frame-origins', () => ({ getEnabledPluginFrameOrigins: vi.fn(async () => []) }));
vi.mock('next-intl/middleware', async () => {
  const { NextResponse } = await import('next/server');
  return { default: () => () => NextResponse.next() };
});

import { proxy } from '@/proxy';
import { DENIED_PATH_PREFIXES, isDeniedPath } from '@/lib/titanium/gate';
import { resetResolverCache } from '@/lib/titanium/resolver';
import { CONTROL_PLANE, json, resolverBody, stubFetch, stubTitaniumEnv, type Handler } from './fixtures';

const RESOLVE = `${CONTROL_PLANE}/api/brand/resolve`;
const KIND_BY_HOST: Record<string, string> = { 'w.a.test': 'webmail', 'login.a.test': 'login', 'odd.a.test': 'mystery' };

const byHost: Handler = (url) => {
  const host = url.searchParams.get('host') ?? '';
  const kind = KIND_BY_HOST[host];
  return kind ? json(resolverBody(host, kind)) : json({ error: 'not_found' }, 404);
};

function load(host: string, path: string, headers: Record<string, string> = {}): Promise<Response> {
  return proxy(new NextRequest(`https://${host}${path}`, {
    headers: { host, 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', ...headers },
  }));
}

beforeEach(() => {
  stubTitaniumEnv();
  resetResolverCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// Concrete paths from the upstream 1.22.1 route tree (also listed in TITANIUM.md).
const DENIED_PATHS = [
  '/admin',
  '/admin/login',
  '/admin/change-password',
  '/admin/branding',
  '/setup',
  '/setup/step',
  '/api/admin/config',
  '/api/admin/branding/logo',
  '/api/admin/change-password',
  '/api/setup/status',
  '/api/setup/finish',
  '/api/auth/impersonate',
  '/api/auth/impersonate/return',
  '/api/auth/verify',
  '/api/auth/totp-token-exchange',
  // Spelling tricks: percent-escapes, doubled slashes, upper case, a locale in front.
  '/api/%61dmin/config',
  '//admin/login',
  '/ADMIN',
  '/en/admin',
  '/api/auth/totp-token-exchange/',
];
const HOSTS: Array<[string, string]> = [
  ['a webmail host', 'w.a.test'],
  ['a login host', 'login.a.test'],
  ['an unknown host', 'nope.test'],
];

describe('denied paths', () => {
  it('covers every prefix listed in DENIED_PATH_PREFIXES', () => {
    for (const prefix of DENIED_PATH_PREFIXES) {
      expect(isDeniedPath(prefix), prefix).toBe(true);
      expect(isDeniedPath(`${prefix}/x/y`), prefix).toBe(true);
    }
    // Neighbours that merely share a leading string stay open.
    expect(isDeniedPath('/settings')).toBe(false);
    expect(isDeniedPath('/en/settings/account')).toBe(false);
    expect(isDeniedPath('/api/auth/token')).toBe(false);
    expect(isDeniedPath('/api/auth/sso/start')).toBe(false);
    expect(isDeniedPath('/api/config')).toBe(false);
  });

  it.each(HOSTS)('answers a neutral 404 for every denied path on %s', async (_label, host) => {
    stubFetch({ [RESOLVE]: byHost });
    for (const path of DENIED_PATHS) {
      const response = await load(host, path);
      expect(response.status, `${host}${path}`).toBe(404);
      expect(await response.text()).toBe('Not Found');
    }
  });

  it('denies them on a webmail host even when the resolver is down', async () => {
    stubFetch({ [RESOLVE]: () => json({ error: 'x' }, 500) });
    expect((await load('w.a.test', '/admin')).status).toBe(404);
  });
});

describe('login-kind host (DR-3a)', () => {
  it.each(['/', '/login', '/app', '/anything', '/en/mail', '/api/config', '/_next/static/chunk.js', '/login?next=%2Fapp'])(
    'redirects %s to the control plane login with the normalized host',
    async (path) => {
      stubFetch({ [RESOLVE]: byHost });
      const response = await load('login.a.test', path);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(`${CONTROL_PLANE}/login?brand=login.a.test`);
    },
  );

  it('normalizes the host in the redirect (case and port)', async () => {
    stubFetch({ [RESOLVE]: byHost });
    const response = await load('LOGIN.A.test:8443', '/');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${CONTROL_PLANE}/login?brand=login.a.test`);
  });

  it('keeps a trailing slash in the control plane URL out of the redirect', async () => {
    vi.stubEnv('TITANIUM_CONTROL_PLANE_URL', `${CONTROL_PLANE}/`);
    stubFetch({ [RESOLVE]: byHost });
    const response = await load('login.a.test', '/');
    expect(response.headers.get('location')).toBe(`${CONTROL_PLANE}/login?brand=login.a.test`);
  });
});

describe('fail closed', () => {
  it.each(['/', '/login', '/app', '/en/mail/folder/inbox/statement.pdf'])('answers a neutral 404 for an unknown host on %s', async (path) => {
    stubFetch({ [RESOLVE]: byHost });
    const response = await load('nope.test', path);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not Found');
    expect(response.headers.get('content-security-policy')).toBeNull();
  });

  it('answers a neutral 404 for a kind other than webmail or login', async () => {
    stubFetch({ [RESOLVE]: byHost });
    const response = await load('odd.a.test', '/');
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not Found');
  });

  const outages: Array<[string, () => Response]> = [
    ['a 500', () => json({ error: 'x' }, 500)],
    ['a 401', () => json({ error: 'x' }, 401)],
    ['malformed JSON', () => new Response('{nope', { status: 200 })],
    ['a timeout', () => {
      throw new DOMException('timeout', 'TimeoutError');
    }],
  ];
  it.each(outages)('answers a neutral 404 on %s from the resolver, for a login host and a webmail host', async (_label, answer) => {
    stubFetch({ [RESOLVE]: answer });
    for (const host of ['w.a.test', 'login.a.test']) {
      const response = await load(host, '/');
      expect(response.status, host).toBe(404);
      expect(await response.text()).toBe('Not Found');
    }
  });

  it('answers a neutral 404 when no Host header names a valid host', async () => {
    const fetchMock = stubFetch({ [RESOLVE]: byHost });
    const response = await proxy(new NextRequest('https://w.a.test/'));
    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('webmail host', () => {
  it('passes through with the upstream security headers', async () => {
    stubFetch({ [RESOLVE]: byHost });
    const response = await load('w.a.test', '/en/mail/folder/inbox/statement.pdf');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toMatch(/script-src 'self' 'nonce-[^']+'/);
  });

  it('is chosen by the Host header, never by X-Forwarded-Host', async () => {
    stubFetch({ [RESOLVE]: byHost });
    const asWebmail = await load('w.a.test', '/en/mail/folder/inbox/statement.pdf', { 'x-forwarded-host': 'login.a.test' });
    expect(asWebmail.status).toBe(200);
    const asNothing = await load('nope.test', '/en/mail/folder/inbox/statement.pdf', { 'x-forwarded-host': 'w.a.test' });
    expect(asNothing.status).toBe(404);
  });
});

describe('probes', () => {
  it('answer on any host without asking the resolver', async () => {
    const fetchMock = stubFetch({ [RESOLVE]: byHost });
    const response = await load('localhost:3000', '/api/health/live');
    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
