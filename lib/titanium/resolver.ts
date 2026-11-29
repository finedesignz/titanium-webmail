/**
 * Titanium Webmail: host resolver client.
 *
 * Asks the control plane (GET <TITANIUM_CONTROL_PLANE_URL>/api/brand/resolve?host=<h>,
 * Authorization: Bearer <WEBMAIL_BRAND_TOKEN>) what a host is and how it is
 * branded. Fail closed: a 404, an error, a timeout or an answer that does not
 * fit the contract is never replaced by a default brand or another host's
 * brand. Answers are cached in memory for 60 s per host. Env is read inside
 * functions, never at module scope.
 */

import { logger } from '@/lib/logger';
import { brandToBranding, type ResolvedBrand } from '@/lib/titanium/brand-map';
import type { DomainBrandingEntry } from '@/lib/admin/domain-branding';

export const RESOLVER_TIMEOUT_MS = 3000;
export const RESOLVER_CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 500;

export interface ResolvedHost {
  brand: ResolvedBrand;
  /** The host the control plane answered for (equals the host asked). */
  host: string;
  /** 'webmail' or 'login' are the kinds this fork acts on; anything else is refused by the callers. */
  kind: string;
}

export type Resolution =
  | { status: 'ok'; value: ResolvedHost }
  | { status: 'not_found' }
  | { status: 'unavailable' };

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const cache = new Map<string, { expiresAt: number; resolution: Resolution }>();

/** Empties the cache (tests). */
export function resetResolverCache(): void {
  cache.clear();
}

function remember(host: string, resolution: Resolution): void {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    // Map keeps insertion order: the first key is the oldest entry.
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(host, { expiresAt: Date.now() + RESOLVER_CACHE_TTL_MS, resolution });
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const color = (value: unknown): string => (typeof value === 'string' && HEX_COLOR_RE.test(value.trim()) ? value.trim().toLowerCase() : '');

/** The answer's body as a ResolvedHost for `host`, or null when it does not fit the contract. */
function parseBody(body: unknown, host: string): ResolvedHost | null {
  if (!body || typeof body !== 'object') return null;
  const { brand, host: hostInfo } = body as { brand?: unknown; host?: unknown };
  if (!brand || typeof brand !== 'object' || !hostInfo || typeof hostInfo !== 'object') return null;
  const b = brand as Record<string, unknown>;
  const h = hostInfo as Record<string, unknown>;
  const productName = str(b.productName).trim();
  if (!productName) return null;
  // The answer must be for the host asked, or it is another host's brand.
  if (typeof h.host !== 'string' || h.host.trim().toLowerCase() !== host) return null;
  if (typeof h.kind !== 'string' || !h.kind) return null;
  return {
    host,
    kind: h.kind,
    brand: {
      productName,
      supportEmail: str(b.supportEmail),
      legalFooter: str(b.legalFooter),
      accentDark: color(b.accentDark),
      accentLight: color(b.accentLight),
      logoUrl: str(b.logoUrl),
    },
  };
}

/**
 * What `host` (already normalized) is. Successful and 404 answers are cached
 * for 60 s; failures are not, so the next request asks again.
 */
export async function resolveHost(host: string): Promise<Resolution> {
  const hit = cache.get(host);
  if (hit && hit.expiresAt > Date.now()) return hit.resolution;

  const base = (process.env.TITANIUM_CONTROL_PLANE_URL ?? '').trim().replace(/\/+$/, '');
  const token = process.env.WEBMAIL_BRAND_TOKEN ?? '';
  if (!base || !token) {
    logger.warn('Titanium resolver is not configured');
    return { status: 'unavailable' };
  }

  let response: Response;
  try {
    response = await fetch(`${base}/api/brand/resolve?host=${encodeURIComponent(host)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(RESOLVER_TIMEOUT_MS),
      redirect: 'error',
      cache: 'no-store',
    });
  } catch {
    logger.warn('Titanium resolver request failed');
    return { status: 'unavailable' };
  }

  if (response.status === 404) {
    const notFound: Resolution = { status: 'not_found' };
    remember(host, notFound);
    return notFound;
  }
  if (!response.ok) {
    logger.warn('Titanium resolver answered with an error', { status: response.status });
    return { status: 'unavailable' };
  }

  let parsed: ResolvedHost | null = null;
  try {
    parsed = parseBody(await response.json(), host);
  } catch {
    parsed = null;
  }
  if (!parsed) {
    logger.warn('Titanium resolver answer does not fit the contract');
    return { status: 'unavailable' };
  }
  const ok: Resolution = { status: 'ok', value: parsed };
  remember(host, ok);
  return ok;
}

/**
 * The upstream-shaped branding of a webmail host, or null for anything that is
 * not a resolvable webmail host (no host, unknown, login kind, resolver down).
 */
export async function resolveWebmailBranding(host: string | null): Promise<DomainBrandingEntry | null> {
  if (!host) return null;
  const resolution = await resolveHost(host);
  if (resolution.status !== 'ok' || resolution.value.kind !== 'webmail') return null;
  return brandToBranding(host, resolution.value.brand);
}
