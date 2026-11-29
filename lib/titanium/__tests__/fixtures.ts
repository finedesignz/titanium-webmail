/**
 * Shared fixtures for the Titanium tests: the control plane's resolver answer
 * (the MP-05-06 contract) and a fetch stub that serves it. Nothing here talks
 * to a real service.
 */
import { vi } from 'vitest';

export const CONTROL_PLANE = 'https://app.test';
export const BRAND_TOKEN = 'fixture-brand-token';
export const ISSUER = 'https://app.test';
export const CLIENT_ID = 'titanium-webmail';

export type Kind = 'webmail' | 'login' | string;

/** The body of GET /api/brand/resolve for an enabled, verified brand host. */
export function resolverBody(host: string, kind: Kind = 'webmail', brand: Record<string, unknown> = {}) {
  return {
    brand: {
      productName: 'Acme Mail',
      supportEmail: 'help@acme.test',
      legalFooter: 'Acme Inc.',
      accentDark: '#7aa2ff',
      accentLight: '#1d4ed8',
      logoUrl: '/brand-assets/acme.svg',
      ...brand,
    },
    host: { host, kind },
  };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

/**
 * Replaces global fetch. `routes` maps an exact `origin + pathname` to a
 * handler; any other URL fails the test run loudly. Returns the mock so tests
 * can count and inspect calls.
 */
export function stubFetch(routes: Record<string, Handler>) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const handler = routes[`${url.origin}${url.pathname}`];
    if (!handler) throw new Error(`unexpected fetch: ${url.origin}${url.pathname}`);
    return handler(url, init);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** Sets the fork's Titanium env for one test file (names only; values are fixtures). */
export function stubTitaniumEnv() {
  vi.stubEnv('TITANIUM_CONTROL_PLANE_URL', CONTROL_PLANE);
  vi.stubEnv('WEBMAIL_BRAND_TOKEN', BRAND_TOKEN);
  vi.stubEnv('OAUTH_ISSUER_URL', ISSUER);
  vi.stubEnv('OAUTH_CLIENT_ID', CLIENT_ID);
  vi.stubEnv('TITANIUM_EDGE_ADDRS', '');
}

/**
 * The body of GET /api/webmail-setup/info (the MP-05-17 contract) for the
 * mailbox x@a.test on the webmail host w.a.test. The proxy test and the panel
 * test both use it, so they stand for the same answer.
 */
export function setupInfoBody(overrides: Record<string, unknown> = {}) {
  return {
    address: 'x@a.test',
    productName: 'Acme Mail',
    imap: { host: 'mail.a.test', port: 993, socket: 'SSL' },
    smtp: { host: 'mail.a.test', port: 587, socket: 'STARTTLS' },
    caldav: 'https://w.a.test/dav/cal',
    carddav: 'https://w.a.test/dav/card',
    autoconfig: true,
    firstLogin: { show: true, testMail: { status: 'none' } },
    appPasswords: { max: 5 },
    ...overrides,
  };
}

/** The name of the cookie that caches the access token (slot 0) and a value for it that is valid for an hour. */
export const ACCESS_COOKIE = 'jmap_at';
export function accessCookieValue(token = 'fixture-access-token', secondsLeft = 3600): string {
  return `${Math.floor(Date.now() / 1000) + secondsLeft}.${token}`;
}
