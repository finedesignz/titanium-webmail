/**
 * Titanium Webmail: what the proxy lets through, per host and path.
 *
 * 1. Upstream operator surface (admin dashboard, setup wizard, impersonation)
 *    and the password sign-in routes answer 404 on every host. No mailbox
 *    password exists, and no brand host has an operator.
 * 2. The host's kind comes from the control plane resolver: a webmail host
 *    passes through; a login host answers every path with a 302 to the control
 *    plane's login page; an unknown host, an unreachable resolver or any other
 *    kind answers a neutral 404 and never renders fork UI.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { controlPlaneBase, requestHost } from '@/lib/titanium/host';
import { neutralNotFound } from '@/lib/titanium/not-found';
import { resolveHost } from '@/lib/titanium/resolver';

/**
 * Path prefixes denied on every host (a prefix matches itself and everything
 * under it). Taken from the upstream 1.22.1 route tree: pages app/(main)/admin
 * and app/(main)/setup; API app/api/admin, app/api/setup and
 * app/api/auth/impersonate (+ /return); the password sign-in routes the login
 * form posts to, app/api/auth/verify (credential pre-check) and
 * app/api/auth/totp-token-exchange (password + TOTP for tokens).
 */
export const DENIED_PATH_PREFIXES = [
  '/admin',
  '/setup',
  '/api/admin',
  '/api/setup',
  '/api/auth/impersonate',
  '/api/auth/verify',
  '/api/auth/totp-token-exchange',
  // Settings > Security (app passwords and other account-security controls that
  // need mail-server scopes the identity provider never grants).
  '/settings/security',
] as const;

const LOCALE_SEGMENT_RE = /^\/[a-z]{2,3}(?:-[a-z0-9]+)?(?=\/)/;

/** Whether `routePath` (decoded, without base path) is one of DENIED_PATH_PREFIXES, with or without a locale segment in front. */
export function isDeniedPath(routePath: string): boolean {
  const path = routePath.toLowerCase().replace(/\/{2,}/g, '/');
  const candidates = [path, path.replace(LOCALE_SEGMENT_RE, '')];
  return candidates.some((candidate) =>
    DENIED_PATH_PREFIXES.some((prefix) => candidate === prefix || candidate.startsWith(`${prefix}/`)),
  );
}

/**
 * The response that ends the request here, or null when the request is for a
 * resolvable webmail host and is not a denied path.
 */
export async function titaniumGate(request: NextRequest, routePath: string): Promise<NextResponse | null> {
  if (isDeniedPath(routePath)) return neutralNotFound();

  const host = requestHost(request.headers);
  if (!host) return neutralNotFound();
  const resolution = await resolveHost(host);
  if (resolution.status !== 'ok') return neutralNotFound();

  if (resolution.value.kind === 'webmail') return null;

  if (resolution.value.kind === 'login') {
    const base = controlPlaneBase();
    if (!base) return neutralNotFound();
    // The same string the control plane builds for a login host; the host is a
    // normalized plain hostname, so it needs no escaping.
    return new NextResponse(null, {
      status: 302,
      headers: { location: `${base}/login?brand=${host}`, 'cache-control': 'no-store' },
    });
  }
  return neutralNotFound();
}
