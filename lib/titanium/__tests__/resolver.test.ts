// @vitest-environment node
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The route consults admin-dashboard overrides before env vars; point it at an
// empty temp dir so nothing local can leak into these assertions.
process.env.ADMIN_CONFIG_DIR = mkdtempSync(path.join(tmpdir(), 'titanium-config-'));

vi.mock('@/lib/logger', () => ({
  configureLogger: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET } from '@/app/api/config/route';
import { normalizeHost, requestHost } from '@/lib/titanium/host';
import { RESOLVER_CACHE_TTL_MS, resetResolverCache, resolveHost } from '@/lib/titanium/resolver';
import {
  BRAND_TOKEN,
  CLIENT_ID,
  CONTROL_PLANE,
  ISSUER,
  json,
  resolverBody,
  stubFetch,
  stubTitaniumEnv,
} from './fixtures';

const RESOLVE = `${CONTROL_PLANE}/api/brand/resolve`;

beforeEach(() => {
  stubTitaniumEnv();
  resetResolverCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('host.ts', () => {
  it('lowercases and strips the port and a trailing dot', () => {
    expect(normalizeHost('W.A.Test:8443')).toBe('w.a.test');
    expect(normalizeHost('w.a.test.')).toBe('w.a.test');
  });

  it('rejects anything that is not a plain hostname', () => {
    for (const bad of ['', '  ', 'a b', 'w.a.test/evil', 'user@w.a.test', '[::1]', '*.a.test', '-a.test', 'a..test']) {
      expect(normalizeHost(bad), bad).toBeNull();
    }
    expect(normalizeHost(null)).toBeNull();
  });

  it('takes the host from the Host header and ignores X-Forwarded-Host without a trusted peer', () => {
    const headers = new Headers({ host: 'w.a.test', 'x-forwarded-host': 'w.b.test' });
    expect(requestHost(headers)).toBe('w.a.test');
    expect(requestHost(headers, '10.0.0.9')).toBe('w.a.test');
  });

  it('honours X-Forwarded-Host only from an address listed in TITANIUM_EDGE_ADDRS', () => {
    vi.stubEnv('TITANIUM_EDGE_ADDRS', '10.0.0.2, 10.0.0.3');
    const headers = new Headers({ host: 'edge.internal', 'x-forwarded-host': 'W.B.test:443, other.test' });
    expect(requestHost(headers, '10.0.0.3')).toBe('w.b.test');
    expect(requestHost(headers, '10.0.0.9')).toBe('edge.internal');
    expect(requestHost(headers, null)).toBe('edge.internal');
  });

  it('gives null, not the Host header, for an invalid forwarded host from a trusted peer', () => {
    vi.stubEnv('TITANIUM_EDGE_ADDRS', '10.0.0.2');
    const headers = new Headers({ host: 'w.a.test', 'x-forwarded-host': 'not a host' });
    expect(requestHost(headers, '10.0.0.2')).toBeNull();
  });
});

describe('resolveHost', () => {
  it('asks the control plane with the bearer token and returns the brand and kind', async () => {
    const fetchMock = stubFetch({ [RESOLVE]: (url) => json(resolverBody(url.searchParams.get('host') ?? '')) });
    const result = await resolveHost('w.a.test');
    expect(result).toMatchObject({
      status: 'ok',
      value: { host: 'w.a.test', kind: 'webmail', brand: { productName: 'Acme Mail', accentLight: '#1d4ed8', accentDark: '#7aa2ff' } },
    });
    const [input, init] = fetchMock.mock.calls[0];
    expect(String(input)).toBe(`${RESOLVE}?host=w.a.test`);
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${BRAND_TOKEN}`);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('makes one fetch for two requests to one host inside 60 s, and never shares an entry between hosts', async () => {
    const fetchMock = stubFetch({
      [RESOLVE]: (url) => {
        const host = url.searchParams.get('host') ?? '';
        return json(resolverBody(host, 'webmail', { productName: `Brand of ${host}` }));
      },
    });
    const a1 = await resolveHost('w.a.test');
    const a2 = await resolveHost('w.a.test');
    const b = await resolveHost('w.b.test');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(a1).toEqual(a2);
    expect(a1).toMatchObject({ value: { brand: { productName: 'Brand of w.a.test' } } });
    expect(b).toMatchObject({ value: { brand: { productName: 'Brand of w.b.test' } } });
  });

  it('asks again once the entry is 60 s old', async () => {
    const fetchMock = stubFetch({ [RESOLVE]: (url) => json(resolverBody(url.searchParams.get('host') ?? '')) });
    const start = Date.now();
    await resolveHost('w.a.test');
    vi.spyOn(Date, 'now').mockReturnValue(start + RESOLVER_CACHE_TTL_MS + 1000);
    await resolveHost('w.a.test');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('answers not_found for a 404 and caches it', async () => {
    const fetchMock = stubFetch({ [RESOLVE]: () => json({ error: 'not_found' }, 404) });
    expect(await resolveHost('nope.test')).toEqual({ status: 'not_found' });
    expect(await resolveHost('nope.test')).toEqual({ status: 'not_found' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  const failures: Array<[string, () => Response]> = [
    ['a 500', () => json({ error: 'x' }, 500)],
    ['a 401', () => json({ error: 'x' }, 401)],
    ['a 503', () => json({ error: 'x' }, 503)],
    ['malformed JSON', () => new Response('{not json', { status: 200 })],
    ['a body without a brand', () => json({ host: { host: 'w.a.test', kind: 'webmail' } })],
    ['a brand without a product name', () => json(resolverBody('w.a.test', 'webmail', { productName: '' }))],
    ['an answer for another host', () => json(resolverBody('w.b.test'))],
  ];
  it.each(failures)('is unavailable on %s and does not cache the failure', async (_label, answer) => {
    const fetchMock = stubFetch({ [RESOLVE]: answer });
    expect(await resolveHost('w.a.test')).toEqual({ status: 'unavailable' });
    expect(await resolveHost('w.a.test')).toEqual({ status: 'unavailable' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is unavailable on a timeout', async () => {
    stubFetch({
      [RESOLVE]: () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
    });
    expect(await resolveHost('w.a.test')).toEqual({ status: 'unavailable' });
  });

  it('is unavailable, without a request, when the control plane URL or token is unset', async () => {
    const fetchMock = stubFetch({});
    vi.stubEnv('WEBMAIL_BRAND_TOKEN', '');
    expect(await resolveHost('w.a.test')).toEqual({ status: 'unavailable' });
    vi.stubEnv('WEBMAIL_BRAND_TOKEN', BRAND_TOKEN);
    vi.stubEnv('TITANIUM_CONTROL_PLANE_URL', '');
    expect(await resolveHost('w.a.test')).toEqual({ status: 'unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/config', () => {
  const get = (host: string | null, extra: Record<string, string> = {}) =>
    GET(new NextRequest('https://w.a.test/api/config', { headers: { ...(host ? { host } : {}), ...extra } }));

  it('returns the request origin as the JMAP URL, the issuer from env and the mapped brand', async () => {
    stubFetch({ [RESOLVE]: (url) => json(resolverBody(url.searchParams.get('host') ?? '')) });
    const response = await get('w.a.test');
    expect(response.status).toBe(200);
    const config = await response.json();
    expect(config).toMatchObject({
      appName: 'Acme Mail',
      jmapServerUrl: 'https://w.a.test',
      oauthIssuerUrl: ISSUER,
      oauthClientId: CLIENT_ID,
      oauthEnabled: true,
      oauthOnly: true,
      oauthPasswordFallbackEnabled: false,
      loginCompanyName: 'Acme Mail',
      faviconUrl: '/brand-assets/acme.svg',
      loginLogoLightUrl: '/brand-assets/acme.svg',
      brandPalette: { light: { primary: '#1d4ed8' }, dark: { primary: '#7aa2ff' } },
    });
    expect(response.headers.get('vary')).toBe('Host');
  });

  it('shows no password sign-in, forgot-password or password-management entry (C-1)', async () => {
    stubFetch({ [RESOLVE]: (url) => json(resolverBody(url.searchParams.get('host') ?? '')) });
    const config = await (await get('w.a.test')).json();
    expect(config).toMatchObject({
      oauthOnly: true,
      oauthPasswordFallbackEnabled: false,
      loginForgotPasswordUrl: '',
      accountManagementUrl: '',
      loginShowTokenLogin: false,
      loginShowTotp: false,
      allowCustomJmapEndpoint: false,
      jmapServers: [],
      devMode: false,
      demoMode: false,
    });
  });

  it('never reveals the mail server origin or another host brand', async () => {
    vi.stubEnv('JMAP_SERVER_URL', 'http://stalwart.internal:8080');
    vi.stubEnv('NEXT_PUBLIC_JMAP_SERVER_URL', 'http://stalwart.internal:8080');
    vi.stubEnv('APP_NAME', 'Upstream Default');
    vi.stubEnv('LOGIN_COMPANY_NAME', 'Global Company');
    stubFetch({
      [RESOLVE]: (url) => {
        const host = url.searchParams.get('host') ?? '';
        return json(resolverBody(host, 'webmail', { productName: `Brand of ${host}` }));
      },
    });
    const a = JSON.stringify(await (await get('w.a.test')).json());
    const b = JSON.stringify(await (await get('w.b.test')).json());
    expect(a).not.toContain('stalwart.internal');
    expect(a).not.toContain('Upstream Default');
    expect(a).not.toContain('Global Company');
    expect(a).toContain('Brand of w.a.test');
    expect(a).not.toContain('w.b.test');
    expect(b).toContain('https://w.b.test');
    expect(b).toContain('Brand of w.b.test');
  });

  it('ignores X-Forwarded-Host when choosing the brand', async () => {
    const fetchMock = stubFetch({
      [RESOLVE]: (url) => json(resolverBody(url.searchParams.get('host') ?? '', 'webmail', { productName: `Brand of ${url.searchParams.get('host')}` })),
    });
    const config = await (await get('w.a.test', { 'x-forwarded-host': 'w.b.test' })).json();
    expect(config.appName).toBe('Brand of w.a.test');
    expect(config.jmapServerUrl).toBe('https://w.a.test');
    expect(fetchMock.mock.calls.map(([input]) => new URL(String(input)).searchParams.get('host'))).toEqual(['w.a.test']);
  });

  const refusals: Array<[string, () => Response]> = [
    ['a 404', () => json({ error: 'not_found' }, 404)],
    ['a 500', () => json({ error: 'x' }, 500)],
    ['malformed JSON', () => new Response('{nope', { status: 200 })],
    ['a login-kind host', () => json(resolverBody('w.a.test', 'login'))],
    ['an unknown kind', () => json(resolverBody('w.a.test', 'mystery'))],
  ];
  it.each(refusals)('answers a neutral 404 on %s, with no brand', async (_label, answer) => {
    stubFetch({ [RESOLVE]: answer });
    const response = await get('w.a.test');
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not Found');
  });

  it('answers a neutral 404 on a timeout and on a missing Host header', async () => {
    stubFetch({
      [RESOLVE]: () => {
        throw new DOMException('timeout', 'TimeoutError');
      },
    });
    expect((await get('w.a.test')).status).toBe(404);
    expect((await GET(new NextRequest('https://w.a.test/api/config'))).status).toBe(404);
  });
});
