// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Task 1 of MP-05-15: the server-side setup proxy (constant allow-list, bearer
// from the access-token cookie, same-origin POSTs, nothing of the browser's
// credentials forwarded), the signed-in gate of /device-setup, the layout
// banner's sign-in check and the locale bypass of /device-setup in the proxy.
// The control plane is a fetch stub following the MP-05-17 contract.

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

const intlSpy = vi.fn();
vi.mock('next-intl/middleware', async () => {
  const { NextResponse } = await import('next/server');
  return {
    default: () => (request: unknown) => {
      intlSpy(request);
      return NextResponse.next();
    },
  };
});

const jar = new Set<string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({ has: (name: string) => jar.has(name), get: (name: string) => (jar.has(name) ? { name, value: 'x' } : undefined) }),
  headers: async () => new Headers({ host: 'w.a.test' }),
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
  usePathname: () => '/device-setup',
}));

import { proxy } from '@/proxy';
import { resetResolverCache } from '@/lib/titanium/resolver';
import { resolveSetupTarget } from '@/lib/titanium/setup-api';
import { FirstLoginBanner } from '@/lib/titanium/first-login-banner';
import { FirstLoginBannerView } from '@/lib/titanium/device-setup';
import DeviceSetupPage from '@/app/(main)/device-setup/page';
import { DELETE, GET, POST, PUT } from '@/app/api/titanium/setup/[...path]/route';
import { ACCESS_COOKIE, CONTROL_PLANE, accessCookieValue, json, resolverBody, setupInfoBody, stubFetch, stubTitaniumEnv } from './fixtures';

const SETUP = `${CONTROL_PLANE}/api/webmail-setup`;
const UUID = '3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b';
const TOKEN = 'fixture-access-token';

type Handler = typeof GET;

function call(
  handler: Handler,
  method: string,
  path: string[],
  init: { headers?: Record<string, string>; body?: unknown; cookie?: string | null } = {},
): Promise<Response> {
  const cookie = init.cookie === undefined ? `${ACCESS_COOKIE}=${accessCookieValue(TOKEN)}; jmap_session=browser-secret; jmap_rt=refresh-secret` : init.cookie;
  const request = new NextRequest(`https://w.a.test/api/titanium/setup/${path.map(encodeURIComponent).join('/')}`, {
    method,
    headers: {
      host: 'w.a.test',
      authorization: 'Bearer browser-supplied',
      ...(cookie ? { cookie } : {}),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) }),
  });
  return handler(request, { params: Promise.resolve({ path }) });
}

beforeEach(() => {
  stubTitaniumEnv();
  resetResolverCache();
  jar.clear();
  intlSpy.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('resolveSetupTarget (the allow-list)', () => {
  const LISTED: Array<[string, string[], string]> = [
    ['GET', ['info'], 'info'],
    ['GET', ['first-login'], 'first-login'],
    ['POST', ['first-login'], 'first-login'],
    ['GET', ['test-email'], 'test-email'],
    ['POST', ['test-email'], 'test-email'],
    ['GET', ['app-passwords'], 'app-passwords'],
    ['POST', ['app-passwords'], 'app-passwords'],
    ['POST', ['mobileconfig-link'], 'mobileconfig-link'],
    ['DELETE', ['app-passwords', UUID], `app-passwords/${UUID}`],
    ['DELETE', ['app-passwords', UUID.toUpperCase()], `app-passwords/${UUID}`],
  ];
  it.each(LISTED)('%s %j -> %s', (method, path, target) => {
    expect(resolveSetupTarget(method, path)).toBe(target);
  });

  const UNLISTED: Array<[string, string[]]> = [
    ['GET', ['..', 'admin']],
    ['GET', ['brand', 'resolve']],
    ['GET', ['info', 'extra']],
    ['GET', ['unlisted']],
    ['GET', ['constructor']],
    ['GET', ['__proto__']],
    ['GET', ['toString']],
    ['GET', ['']],
    ['GET', []],
    ['GET', ['info/../../admin']],
    ['DELETE', ['app-passwords', 'not-a-uuid']],
    ['DELETE', ['app-passwords', `${UUID}/..`]],
    ['DELETE', ['app-passwords', '../info']],
    ['DELETE', ['app-passwords']],
    ['GET', ['mobileconfig-link']],
    ['GET', ['app-passwords', UUID]],
    ['POST', ['app-passwords', UUID]],
    ['PUT', ['app-passwords']],
    ['POST', ['info']],
  ];
  it.each(UNLISTED)('%s %j is refused', (method, path) => {
    expect(resolveSetupTarget(method, path)).toBeNull();
  });
});

describe('forwarding', () => {
  it('forwards GET info with the cached access token and the validated host, and returns the body', async () => {
    const mock = stubFetch({ [`${SETUP}/info`]: () => json(setupInfoBody()) });
    const response = await call(GET, 'GET', ['info']);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(setupInfoBody());
    expect(response.headers.get('cache-control')).toBe('no-store');

    expect(mock).toHaveBeenCalledTimes(1);
    const init = mock.mock.calls[0][1] as RequestInit;
    const sent = init.headers as Record<string, string>;
    expect(init.method).toBe('GET');
    expect(sent.authorization).toBe(`Bearer ${TOKEN}`);
    expect(sent['x-titanium-host']).toBe('w.a.test');
    // The browser's own credentials never travel on.
    expect(Object.keys(sent).map((name) => name.toLowerCase())).not.toContain('cookie');
    expect(JSON.stringify(sent)).not.toContain('browser-supplied');
    expect(JSON.stringify(sent)).not.toContain('browser-secret');
    expect(JSON.stringify(sent)).not.toContain('refresh-secret');
    expect(init.redirect).toBe('manual');
  });

  it('takes the host from the Host header, normalized', async () => {
    const mock = stubFetch({ [`${SETUP}/info`]: () => json(setupInfoBody()) });
    await call(GET, 'GET', ['info'], { headers: { host: 'W.A.test:8443', 'x-forwarded-host': 'evil.test' } });
    expect((mock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ 'x-titanium-host': 'w.a.test' });
  });

  it('forwards DELETE of one app password by its UUID', async () => {
    const mock = stubFetch({ [`${SETUP}/app-passwords/${UUID}`]: () => new Response(null, { status: 204 }) });
    const response = await call(DELETE, 'DELETE', ['app-passwords', UUID]);
    expect(response.status).toBe(204);
    expect((mock.mock.calls[0][1] as RequestInit).method).toBe('DELETE');
  });

  it('rebuilds the body of create: only a trimmed label travels on', async () => {
    const mock = stubFetch({ [`${SETUP}/app-passwords`]: () => json({ id: UUID, label: 'Phone', password: 'p-w', createdAt: '2026-11-29T00:00:00Z' }, 201) });
    const response = await call(POST, 'POST', ['app-passwords'], { body: { label: '  Phone  ', password: 'chosen', mailbox: 'y@a.test' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ password: 'p-w' });
    expect((mock.mock.calls[0][1] as RequestInit).body).toBe('{"label":"Phone"}');
  });

  it('forwards dismiss as exactly {action: dismiss}', async () => {
    const mock = stubFetch({ [`${SETUP}/first-login`]: () => json({ ok: true }) });
    await call(POST, 'POST', ['first-login'], { body: { action: 'dismiss', extra: 1 } });
    expect((mock.mock.calls[0][1] as RequestInit).body).toBe('{"action":"dismiss"}');
  });

  it('sends no body for test-email and mobileconfig-link, whatever the browser sent', async () => {
    const mock = stubFetch({
      [`${SETUP}/test-email`]: () => json({ status: 'sent' }),
      [`${SETUP}/mobileconfig-link`]: () => json({ url: 'https://w.a.test/api/webmail-setup/profile/abc' }),
    });
    await call(POST, 'POST', ['test-email'], { body: { to: 'victim@elsewhere.test' } });
    await call(POST, 'POST', ['mobileconfig-link'], { body: { host: 'evil.test' } });
    for (const [, init] of mock.mock.calls) {
      expect((init as RequestInit).body).toBeUndefined();
    }
  });
});

describe('refusals', () => {
  const REFUSED: Array<[string, string, string[]]> = [
    ['traversal', 'GET', ['..', 'admin']],
    ['another control-plane route', 'GET', ['brand', 'resolve']],
    ['an unlisted path', 'GET', ['unlisted']],
    ['an id that is not a UUID', 'DELETE', ['app-passwords', 'not-a-uuid']],
    ['an escaped traversal as id', 'DELETE', ['app-passwords', '..%2f..%2fadmin']],
    ['DELETE on the collection', 'DELETE', ['app-passwords']],
    ['GET on mobileconfig-link', 'GET', ['mobileconfig-link']],
    ['PUT on info', 'PUT', ['info']],
  ];

  it.each(REFUSED)('answers 404 and calls nothing: %s', async (_label, method, path) => {
    const mock = stubFetch({});
    const handler = method === 'GET' ? GET : method === 'DELETE' ? DELETE : PUT;
    const response = await call(handler, method, path);
    expect(response.status).toBe(404);
    expect(mock).not.toHaveBeenCalled();
  });

  it('answers 403 to a cross-origin POST and calls nothing', async () => {
    const mock = stubFetch({});
    const response = await call(POST, 'POST', ['app-passwords'], { body: { label: 'x' }, headers: { origin: 'https://evil.test' } });
    expect(response.status).toBe(403);
    expect(mock).not.toHaveBeenCalled();
  });

  it('answers 403 when the browser says the POST is cross-site', async () => {
    const mock = stubFetch({});
    const response = await call(POST, 'POST', ['test-email'], { headers: { 'sec-fetch-site': 'cross-site' } });
    expect(response.status).toBe(403);
    expect(mock).not.toHaveBeenCalled();
  });

  it('accepts a POST from the same origin', async () => {
    stubFetch({ [`${SETUP}/test-email`]: () => json({ status: 'sent' }) });
    const response = await call(POST, 'POST', ['test-email'], { headers: { origin: 'https://w.a.test', 'sec-fetch-site': 'same-origin' } });
    expect(response.status).toBe(200);
  });

  it('answers 401 without a call when there is no access token cookie, or it has run out', async () => {
    const mock = stubFetch({});
    const none = await call(GET, 'GET', ['info'], { cookie: null });
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual({ error: 'no_access_token' });
    const expired = await call(GET, 'GET', ['info'], { cookie: `${ACCESS_COOKIE}=${accessCookieValue(TOKEN, 10)}` });
    expect(expired.status).toBe(401);
    expect(mock).not.toHaveBeenCalled();
  });

  it.each([
    ['no JSON', 'not json'],
    ['an empty label', { label: '   ' }],
    ['a label over 64 characters', { label: 'x'.repeat(65) }],
    ['a label that is not text', { label: 5 }],
  ])('answers 400 to create with %s', async (_label, body) => {
    const mock = stubFetch({});
    const response = await call(POST, 'POST', ['app-passwords'], { body });
    expect(response.status).toBe(400);
    expect(mock).not.toHaveBeenCalled();
  });

  it('answers 400 to any first-login action but dismiss', async () => {
    const mock = stubFetch({});
    expect((await call(POST, 'POST', ['first-login'], { body: { action: 'reset' } })).status).toBe(400);
    expect(mock).not.toHaveBeenCalled();
  });

  it('answers 503 when the control plane URL is not configured', async () => {
    vi.stubEnv('TITANIUM_CONTROL_PLANE_URL', '');
    const mock = stubFetch({});
    const response = await call(GET, 'GET', ['info']);
    expect(response.status).toBe(503);
    expect(mock).not.toHaveBeenCalled();
  });
});

describe('answers from the control plane', () => {
  it('passes a 409 app_password_limit through as its code only', async () => {
    stubFetch({ [`${SETUP}/app-passwords`]: () => json({ error: 'app_password_limit', detail: 'internal detail' }, 409) });
    const response = await call(POST, 'POST', ['app-passwords'], { body: { label: 'x' } });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'app_password_limit' });
  });

  it('passes 401 on so the browser can renew its token', async () => {
    stubFetch({ [`${SETUP}/info`]: () => json({ error: 'invalid_token' }, 401) });
    const response = await call(GET, 'GET', ['info']);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'invalid_token' });
  });

  it('answers 502 for an unexpected status, an unreachable control plane and a body that is not JSON', async () => {
    stubFetch({ [`${SETUP}/info`]: () => new Response('boom', { status: 500 }) });
    expect((await call(GET, 'GET', ['info'])).status).toBe(502);
    stubFetch({ [`${SETUP}/info`]: () => { throw new Error('connect ECONNREFUSED'); } });
    expect((await call(GET, 'GET', ['info'])).status).toBe(502);
    stubFetch({ [`${SETUP}/info`]: () => new Response('<html>', { status: 200 }) });
    expect((await call(GET, 'GET', ['info'])).status).toBe(502);
  });

  it('does not repeat an error text that is not a plain code', async () => {
    stubFetch({ [`${SETUP}/test-email`]: () => json({ error: 'Stack trace: at x' }, 400) });
    const response = await call(POST, 'POST', ['test-email']);
    expect(await response.json()).toEqual({ error: 'upstream_error' });
  });
});

describe('/device-setup', () => {
  it('sends a signed-out visitor to the sign-in page', async () => {
    await expect(DeviceSetupPage()).rejects.toThrow('NEXT_REDIRECT:/login');
  });

  it('renders the panel for a signed-in visitor', async () => {
    jar.add('jmap_rt');
    const page = await DeviceSetupPage();
    expect(page).toBeTruthy();
  });

  it('is not localized: the locale middleware skips it, and runs for a mail path', async () => {
    stubFetch({ [`${CONTROL_PLANE}/api/brand/resolve`]: (url) => json(resolverBody(url.searchParams.get('host') ?? '')) });
    const load = (path: string) => proxy(new NextRequest(`https://w.a.test${path}`, {
      headers: { host: 'w.a.test', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', cookie: 'jmap_rt=x' },
    }));
    expect((await load('/device-setup')).status).toBe(200);
    expect(intlSpy).not.toHaveBeenCalled();
    await load('/mail');
    expect(intlSpy).toHaveBeenCalledTimes(1);
  });
});

describe('the layout banner', () => {
  it('draws nothing without a sign-in cookie and the client banner with one', async () => {
    expect(await FirstLoginBanner()).toBeNull();
    jar.add('jmap_rt');
    const element = await FirstLoginBanner();
    expect(element).not.toBeNull();
    expect((element as { type: unknown }).type).toBe(FirstLoginBannerView);
  });
});
