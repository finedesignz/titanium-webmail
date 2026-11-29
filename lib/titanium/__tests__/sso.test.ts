// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// SSO against our issuer, per host: start builds the authorize URL from the
// discovery document and the validated request host, complete refuses any
// callback that is not for the same host and any id_token that does not check
// out. The control plane is a fetch stub; nothing talks to a real service.

vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => 's'.repeat(64),
  hasSessionSecret: () => true,
}));
vi.mock('@/lib/logger', () => ({
  configureLogger: vi.fn(),
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}));

const jar = new Map<string, string>();
const cookieStore = {
  get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  set: (name: string, value: string) => { jar.set(name, value); },
  delete: (arg: string | { name: string }) => { jar.delete(typeof arg === 'string' ? arg : arg.name); },
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
};
vi.mock('next/headers', () => ({ cookies: async () => cookieStore }));

const exchangeCodeForTokens = vi.fn();
vi.mock('@/lib/oauth/token-exchange', () => ({
  exchangeCodeForTokens: (...args: unknown[]) => exchangeCodeForTokens(...args),
  getTokenEndpoint: async () => 'https://app.test/oidc/token',
  getRequiredConfig: () => ({ clientId: 'titanium-webmail', serverUrl: 'https://mail.internal', discoveryUrl: 'https://app.test' }),
  hasClientSecret: () => false,
}));

vi.mock('@/lib/oauth/tokens', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/oauth/tokens')>()),
  getOauthResource: () => '',
}));

import { decryptPayload } from '@/lib/auth/crypto';
import { POST as startPost } from '@/app/api/auth/sso/start/route';
import { POST as completePost } from '@/app/api/auth/sso/complete/route';
import { TITANIUM_SCOPES, resetOidcCaches } from '@/lib/titanium/oidc';
import { resetResolverCache } from '@/lib/titanium/resolver';
import { CLIENT_ID, CONTROL_PLANE, ISSUER, json, resolverBody, stubFetch, stubTitaniumEnv } from './fixtures';

const KIND_BY_HOST: Record<string, string> = { 'w.a.test': 'webmail', 'w.b.test': 'webmail', 'login.a.test': 'login' };

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };

const DISCOVERY = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/oidc/authorize`,
  token_endpoint: `${ISSUER}/oidc/token`,
  jwks_uri: `${ISSUER}/oidc/jwks`,
};

let discoveryFetches = 0;

function stubControlPlane() {
  return stubFetch({
    [`${CONTROL_PLANE}/api/brand/resolve`]: (url) => {
      const host = url.searchParams.get('host') ?? '';
      const kind = KIND_BY_HOST[host];
      return kind ? json(resolverBody(host, kind)) : json({ error: 'not_found' }, 404);
    },
    [`${ISSUER}/.well-known/openid-configuration`]: () => {
      discoveryFetches += 1;
      return json(DISCOVERY);
    },
    [`${ISSUER}/oidc/jwks`]: () => json({ keys: [JWK] }),
  });
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function jwt(claims: Record<string, unknown>, options: { key?: KeyObject; header?: Record<string, unknown> } = {}): string {
  const input = `${b64(options.header ?? { alg: 'RS256', kid: 'k1' })}.${b64(claims)}`;
  const signature = sign('RSA-SHA256', Buffer.from(input), options.key ?? privateKey).toString('base64url');
  return `${input}.${signature}`;
}

const inFiveMinutes = () => Math.floor(Date.now() / 1000) + 300;

function claimsFor(nonce: string | null, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { iss: ISSUER, aud: CLIENT_ID, sub: 'user-1', email: 'user@a.test', exp: inFiveMinutes(), nonce: nonce ?? undefined, ...over };
}

function post(host: string, route: 'start' | 'complete', body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return new NextRequest(`https://${host}/api/auth/sso/${route}`, {
    method: 'POST',
    headers: { host, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    body: JSON.stringify(body),
  });
}

async function start(host = 'w.a.test', body: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const response = await startPost(post(host, 'start', { locale: 'en', ...body }, headers));
  const answer = response.status === 200 ? await response.json() : null;
  return { response, answer };
}

function params(authorizeUrl: string) {
  return new URL(authorizeUrl).searchParams;
}

/** A full sign-in: start on `startHost`, then complete on `completeHost` with the id_token `idToken` builds from the stored nonce. */
async function signIn(
  idToken: (nonce: string) => string | undefined,
  options: { startHost?: string; completeHost?: string; iss?: string | null; state?: string } = {},
) {
  const { answer } = await start(options.startHost ?? 'w.a.test');
  const nonce = params(answer.authorize_url).get('nonce') as string;
  exchangeCodeForTokens.mockResolvedValue({ access_token: 'at', refresh_token: 'rt', id_token: idToken(nonce), expires_in: 600 });
  const body: Record<string, unknown> = { code: 'code-1', state: options.state ?? answer.state };
  if (options.iss !== null) body.iss = options.iss ?? ISSUER;
  const response = await completePost(post(options.completeHost ?? options.startHost ?? 'w.a.test', 'complete', body));
  return { response, nonce };
}

beforeEach(() => {
  stubTitaniumEnv();
  resetResolverCache();
  resetOidcCaches();
  jar.clear();
  exchangeCodeForTokens.mockReset();
  discoveryFetches = 0;
  stubControlPlane();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/auth/sso/start', () => {
  it('redirects to the discovery authorize endpoint with S256 PKCE, state, nonce and the host callback', async () => {
    const { response, answer } = await start('w.a.test');
    expect(response.status).toBe(200);
    expect(answer.authorize_url.startsWith(`${ISSUER}/oidc/authorize?`)).toBe(true);
    const query = params(answer.authorize_url);
    expect(query.get('client_id')).toBe(CLIENT_ID);
    expect(query.get('redirect_uri')).toBe('https://w.a.test/auth/callback');
    expect(query.get('response_type')).toBe('code');
    expect(query.get('code_challenge_method')).toBe('S256');
    expect(query.get('code_challenge')).toBeTruthy();
    expect(query.get('state')).toBe(answer.state);
    expect(query.get('nonce')).toBeTruthy();
    expect(query.get('scope')).toBe(TITANIUM_SCOPES);
    expect(query.get('scope')?.split(' ')).toEqual([
      'openid', 'email', 'profile', 'offline_access',
      'urn:ietf:params:oauth:scope:mail',
      'urn:ietf:params:oauth:scope:contacts',
      'urn:ietf:params:oauth:scope:calendars',
      'urn:ietf:params:oauth:scope:files',
    ]);
  });

  it('derives the callback from the second host too, never from the request body', async () => {
    const { answer } = await start('w.b.test', { redirect_uri: 'https://w.a.test/auth/callback' });
    expect(params(answer.authorize_url).get('redirect_uri')).toBe('https://w.b.test/auth/callback');
  });

  it('ignores an authorizeOverride in the body, a cookie and the environment', async () => {
    vi.stubEnv('OAUTH_AUTHORIZE_URL', 'https://evil.test/authorize');
    jar.set('authorizeOverride', 'https://evil.test/authorize');
    const { answer } = await start('w.a.test', { authorizeOverride: 'https://evil.test/authorize', redirect_uri: 'https://evil.test/cb' });
    expect(answer.authorize_url.startsWith(`${ISSUER}/oidc/authorize?`)).toBe(true);
    expect(answer.authorize_url).not.toContain('evil.test');
  });

  it('seals the nonce, host, redirect and issuer expectations for /complete', async () => {
    const { answer } = await start('w.a.test');
    const pending = decryptPayload(jar.get('sso_pending') as string, 'sso-pending') as Record<string, unknown>;
    expect(pending).toMatchObject({
      state: answer.state,
      nonce: params(answer.authorize_url).get('nonce'),
      host: 'w.a.test',
      redirect_uri: 'https://w.a.test/auth/callback',
      issuer: ISSUER,
      iss_required: true,
    });
  });

  it('fetches discovery once for two sign-ins inside five minutes', async () => {
    await start('w.a.test');
    await start('w.b.test');
    expect(discoveryFetches).toBe(1);
  });

  it.each([
    ['a login-kind host', 'login.a.test'],
    ['an unknown host', 'nope.test'],
  ])('answers a neutral 404 on %s', async (_label, host) => {
    const { response } = await start(host);
    expect(response.status).toBe(404);
    expect(jar.has('sso_pending')).toBe(false);
  });

  it('ignores X-Forwarded-Host when choosing the callback', async () => {
    const { answer } = await start('w.a.test', {}, { 'x-forwarded-host': 'w.b.test' });
    expect(params(answer.authorize_url).get('redirect_uri')).toBe('https://w.a.test/auth/callback');
  });

  it('answers 502 when discovery is not served', async () => {
    stubFetch({
      [`${CONTROL_PLANE}/api/brand/resolve`]: () => json(resolverBody('w.a.test')),
      [`${ISSUER}/.well-known/openid-configuration`]: () => json({ error: 'x' }, 500),
    });
    const { response } = await start('w.a.test');
    expect(response.status).toBe(502);
    expect(jar.has('sso_pending')).toBe(false);
  });

  it('answers 502 when discovery names another issuer', async () => {
    stubFetch({
      [`${CONTROL_PLANE}/api/brand/resolve`]: () => json(resolverBody('w.a.test')),
      [`${ISSUER}/.well-known/openid-configuration`]: () => json({ ...DISCOVERY, issuer: 'https://evil.test' }),
    });
    const { response } = await start('w.a.test');
    expect(response.status).toBe(502);
  });
});

describe('POST /api/auth/sso/complete: callback checks before any token request', () => {
  it('rejects a mismatched state', async () => {
    const { response } = await signIn((nonce) => jwt(claimsFor(nonce)), { state: 'forged-state' });
    expect(response.status).toBe(400);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });

  it('rejects a callback with no iss', async () => {
    const { response } = await signIn((nonce) => jwt(claimsFor(nonce)), { iss: null });
    expect(response.status).toBe(400);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });

  it('rejects a callback with the wrong iss', async () => {
    const { response } = await signIn((nonce) => jwt(claimsFor(nonce)), { iss: 'https://evil.test' });
    expect(response.status).toBe(400);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });

  it('rejects a callback on a different host than the sign-in started on', async () => {
    const { response } = await signIn((nonce) => jwt(claimsFor(nonce)), { startHost: 'w.a.test', completeHost: 'w.b.test' });
    expect(response.status).toBe(400);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
    expect(jar.has('jmap_rt')).toBe(false);
  });
});

describe('POST /api/auth/sso/complete: id_token validation (W11)', () => {
  it('accepts a valid id_token and stores the session', async () => {
    const { response } = await signIn((nonce) => jwt(claimsFor(nonce)));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ access_token: 'at' });
    expect(jar.get('jmap_rt')).toBe('rt');
    expect(exchangeCodeForTokens).toHaveBeenCalledTimes(1);
    // The token request carries the host callback the authorize request used.
    expect(exchangeCodeForTokens.mock.calls[0][2]).toBe('https://w.a.test/auth/callback');
  });

  it('accepts an audience list that includes the client', async () => {
    const { response } = await signIn((nonce) => jwt(claimsFor(nonce, { aud: ['other-client', CLIENT_ID] })));
    expect(response.status).toBe(200);
  });

  const rejected: Array<[string, (nonce: string) => string | undefined]> = [
    ['a wrong nonce', (nonce) => jwt(claimsFor(`${nonce}x`))],
    ['a missing nonce', () => jwt(claimsFor(null))],
    ['a wrong aud', (nonce) => jwt(claimsFor(nonce, { aud: 'someone-else' }))],
    ['a wrong iss', (nonce) => jwt(claimsFor(nonce, { iss: 'https://evil.test' }))],
    ['an expired token', (nonce) => jwt(claimsFor(nonce, { exp: Math.floor(Date.now() / 1000) - 10 }))],
    ['an unsigned (alg none) token', (nonce) => `${b64({ alg: 'none' })}.${b64(claimsFor(nonce))}.`],
    ['an unsigned token that still carries a signature part', (nonce) => `${b64({ alg: 'none' })}.${b64(claimsFor(nonce))}.c2ln`],
    ['an HMAC-signed token', (nonce) => `${b64({ alg: 'HS256', kid: 'k1' })}.${b64(claimsFor(nonce))}.c2ln`],
    ['a token signed by another key', (nonce) => jwt(claimsFor(nonce), { key: other.privateKey })],
    ['a token naming a key the issuer does not publish', (nonce) => jwt(claimsFor(nonce), { header: { alg: 'RS256', kid: 'unknown' } })],
    ['no id_token at all', () => undefined],
    ['a malformed id_token', () => 'not-a-jwt'],
  ];

  it.each(rejected)('rejects %s and stores no token', async (_label, idToken) => {
    const { response } = await signIn(idToken);
    expect(response.status).toBe(401);
    expect(jar.has('jmap_rt')).toBe(false);
    expect(jar.has('sso_pending')).toBe(false);
  });

  it('rejects an id_token replayed from another sign-in (its nonce is not this one)', async () => {
    const first = await signIn((nonce) => jwt(claimsFor(nonce)));
    expect(first.response.status).toBe(200);
    jar.clear();
    const replay = await signIn(() => jwt(claimsFor(first.nonce)));
    expect(replay.response.status).toBe(401);
    expect(jar.has('jmap_rt')).toBe(false);
  });
});

describe('build', () => {
  it('pins the locale prefix to never so the callback path is /auth/callback', () => {
    const dockerfile = readFileSync(path.join(process.cwd(), 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/^ARG NEXT_PUBLIC_LOCALE_PREFIX=never\r?$/m);
    expect(dockerfile).toMatch(/^ENV NEXT_PUBLIC_LOCALE_PREFIX=\$NEXT_PUBLIC_LOCALE_PREFIX\r?$/m);
  });
});
