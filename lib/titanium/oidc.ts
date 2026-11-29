/**
 * Titanium Webmail: the one OpenID provider this fork signs in at.
 *
 * Issuer and client id come from OAUTH_ISSUER_URL and OAUTH_CLIENT_ID (read
 * inside functions). Discovery is read from <issuer>/.well-known/openid-configuration
 * and cached for 5 minutes; the JWKS it names is cached the same way. The
 * id_token is checked here before a sign-in is accepted: RS256 signature
 * against the JWKS, iss, aud, exp and the nonce stored when the sign-in
 * started. Signature checks use node:crypto, so no JWT library is added.
 */

import { createPublicKey, timingSafeEqual, verify } from 'node:crypto';

/** Scopes asked for at sign-in: OIDC scopes plus the four data scopes. No urn:stalwart scope. */
export const TITANIUM_SCOPES = [
  'openid',
  'email',
  'profile',
  'offline_access',
  'urn:ietf:params:oauth:scope:mail',
  'urn:ietf:params:oauth:scope:contacts',
  'urn:ietf:params:oauth:scope:calendars',
  'urn:ietf:params:oauth:scope:files',
].join(' ');

/** The path of the callback page on a webmail host (NEXT_PUBLIC_LOCALE_PREFIX=never). */
export const CALLBACK_PATH = '/auth/callback';

export const DISCOVERY_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4000;
const MIN_RSA_MODULUS_BYTES = 256; // 2048 bits

const trimSlashes = (value: string) => value.replace(/\/+$/, '');

export interface OidcEnv {
  issuer: string;
  clientId: string;
}

/** OAUTH_ISSUER_URL (no trailing slash) and OAUTH_CLIENT_ID, or null when either is unset. */
export function oidcEnv(): OidcEnv | null {
  const issuer = trimSlashes((process.env.OAUTH_ISSUER_URL ?? '').trim());
  const clientId = (process.env.OAUTH_CLIENT_ID ?? '').trim();
  return issuer && clientId ? { issuer, clientId } : null;
}

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

interface Jwk {
  kty?: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

const discoveryCache = new Map<string, { expiresAt: number; value: Discovery }>();
const jwksCache = new Map<string, { expiresAt: number; keys: Jwk[] }>();

/** Empties the discovery and JWKS caches (tests). */
export function resetOidcCaches(): void {
  discoveryCache.clear();
  jwksCache.clear();
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * The issuer's discovery document, or null when it cannot be read or does not
 * fit: it must name OAUTH_ISSUER_URL as its issuer, and every endpoint it
 * lists must sit on the issuer's origin. Failures are not cached.
 */
export async function getDiscovery(): Promise<Discovery | null> {
  const env = oidcEnv();
  if (!env) return null;
  const hit = discoveryCache.get(env.issuer);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  let doc: Record<string, unknown>;
  try {
    const body = await fetchJson(`${env.issuer}/.well-known/openid-configuration`);
    if (!body || typeof body !== 'object') return null;
    doc = body as Record<string, unknown>;
  } catch {
    return null;
  }
  const { issuer, authorization_endpoint, token_endpoint, jwks_uri } = doc;
  if (
    typeof issuer !== 'string' || trimSlashes(issuer) !== env.issuer ||
    typeof authorization_endpoint !== 'string' || !sameOrigin(authorization_endpoint, env.issuer) ||
    typeof token_endpoint !== 'string' || !sameOrigin(token_endpoint, env.issuer) ||
    typeof jwks_uri !== 'string' || !sameOrigin(jwks_uri, env.issuer)
  ) {
    return null;
  }
  const value: Discovery = { issuer: env.issuer, authorization_endpoint, token_endpoint, jwks_uri };
  discoveryCache.set(env.issuer, { expiresAt: Date.now() + DISCOVERY_TTL_MS, value });
  return value;
}

async function getJwks(jwksUri: string, fresh: boolean): Promise<Jwk[]> {
  const hit = jwksCache.get(jwksUri);
  if (!fresh && hit && hit.expiresAt > Date.now()) return hit.keys;
  const body = await fetchJson(jwksUri);
  const list = body && typeof body === 'object' ? (body as { keys?: unknown }).keys : undefined;
  if (!Array.isArray(list)) throw new Error('JWKS has no keys');
  const keys = list.filter((key): key is Jwk => !!key && typeof key === 'object');
  jwksCache.set(jwksUri, { expiresAt: Date.now() + DISCOVERY_TTL_MS, keys });
  return keys;
}

function decodeJson(part: string): Record<string, unknown> {
  const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
  return value as Record<string, unknown>;
}

/** The RS256 signing keys of `keys` that could have signed a token with this `kid`. */
function candidateKeys(keys: Jwk[], kid: unknown): Jwk[] {
  return keys.filter((key) =>
    key.kty === 'RSA' &&
    typeof key.n === 'string' && typeof key.e === 'string' &&
    (key.alg === undefined || key.alg === 'RS256') &&
    (key.use === undefined || key.use === 'sig') &&
    Buffer.from(key.n, 'base64url').length >= MIN_RSA_MODULUS_BYTES &&
    (typeof kid !== 'string' || key.kid === kid),
  );
}

function signatureValid(signingInput: string, signature: Buffer, key: Jwk): boolean {
  try {
    const publicKey = createPublicKey({ key: { kty: 'RSA', n: key.n, e: key.e }, format: 'jwk' });
    return verify('RSA-SHA256', Buffer.from(signingInput), publicKey, signature);
  } catch {
    return false;
  }
}

function nonceMatches(actual: unknown, expected: unknown): boolean {
  if (typeof actual !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Accepts `idToken` only when it is a well-formed RS256 JWT signed by a key of
 * the issuer's JWKS, issued by OAUTH_ISSUER_URL for OAUTH_CLIENT_ID, not
 * expired, and carrying `expectedNonce`. Throws on anything else; the message
 * names the failed check and never carries token content.
 */
export async function verifyIdToken(idToken: unknown, expectedNonce: unknown): Promise<Record<string, unknown>> {
  const env = oidcEnv();
  if (!env) throw new Error('id_token: OIDC is not configured');
  if (typeof idToken !== 'string') throw new Error('id_token: missing');
  const parts = idToken.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) throw new Error('id_token: malformed');

  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
  } catch {
    throw new Error('id_token: malformed');
  }
  // Allow-list of one: rejects alg none and the HMAC family.
  if (header.alg !== 'RS256') throw new Error('id_token: algorithm not allowed');

  const discovery = await getDiscovery();
  if (!discovery) throw new Error('id_token: discovery unavailable');

  const signingInput = `${parts[0]}.${parts[1]}`;
  const signature = Buffer.from(parts[2], 'base64url');
  let verified = false;
  // A key rotated in since the cached JWKS was read is found by one fresh read.
  for (const fresh of [false, true]) {
    const keys = candidateKeys(await getJwks(discovery.jwks_uri, fresh), header.kid);
    if (keys.some((key) => signatureValid(signingInput, signature, key))) {
      verified = true;
      break;
    }
  }
  if (!verified) throw new Error('id_token: signature not valid');

  if (typeof claims.iss !== 'string' || trimSlashes(claims.iss) !== env.issuer) throw new Error('id_token: wrong issuer');
  const aud = claims.aud;
  const audOk = typeof aud === 'string' ? aud === env.clientId : Array.isArray(aud) && aud.includes(env.clientId);
  if (!audOk) throw new Error('id_token: wrong audience');
  if (typeof claims.exp !== 'number' || !(claims.exp * 1000 > Date.now())) throw new Error('id_token: expired');
  if (!nonceMatches(claims.nonce, expectedNonce)) throw new Error('id_token: nonce mismatch');
  return claims;
}
