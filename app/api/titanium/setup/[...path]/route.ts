import { NextRequest, NextResponse } from 'next/server';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { accessTokenCookieName, decodeCachedAccessToken } from '@/lib/oauth/tokens';
import { controlPlaneBase, requestHost } from '@/lib/titanium/host';
import { neutralNotFound } from '@/lib/titanium/not-found';
import { resolveSetupTarget } from '@/lib/titanium/setup-api';

/**
 * Titanium Webmail: server-side proxy from the device setup panel to the
 * control plane's /api/webmail-setup/* routes (WEB-07, MAIL-06).
 *
 * - Only the paths and methods in lib/titanium/setup-api.ts are forwarded; the
 *   target URL is built from that constant list, never from the raw path.
 * - The bearer token is the access token the sign-in cached in the httpOnly
 *   access-token cookie (slot 0). The browser's own Cookie and Authorization
 *   headers are never forwarded, and no cookie comes back.
 * - X-Titanium-Host is the validated request host; the control plane resolves
 *   the mailbox from the token and that host.
 * - Request bodies are rebuilt from the fields each route takes, so nothing
 *   else the browser sent travels on. A returned error body keeps only its
 *   `error` code. Nothing is logged: bodies can hold an app password.
 */

export const dynamic = 'force-dynamic';

const UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_REQUEST_BODY_CHARS = 2048;
const MAX_UPSTREAM_BODY_CHARS = 64 * 1024;
const LABEL_MAX = 64;
/** Control-plane statuses passed through unchanged; anything else is a 502. */
const PASSED_STATUSES = new Set([200, 201, 202, 204, 400, 401, 403, 404, 409, 429, 503]);
const ERROR_CODE_RE = /^[a-z0-9_]{1,64}$/;

function reply(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The JSON body to forward for this target, undefined for none, or null when the browser's body is not acceptable. */
async function outgoingBody(target: string, method: string, request: NextRequest): Promise<string | undefined | null> {
  if (method !== 'POST') return undefined;
  if (target !== 'first-login' && target !== 'app-passwords') return undefined;
  const text = await request.text();
  if (text.length > MAX_REQUEST_BODY_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (target === 'first-login') {
    return parsed.action === 'dismiss' ? JSON.stringify({ action: 'dismiss' }) : null;
  }
  const label = typeof parsed.label === 'string' ? parsed.label.trim() : '';
  return label.length >= 1 && label.length <= LABEL_MAX ? JSON.stringify({ label }) : null;
}

async function handle(request: NextRequest, context: { params: Promise<{ path: string[] }> }): Promise<NextResponse> {
  const { path } = await context.params;
  const method = request.method.toUpperCase();
  const target = resolveSetupTarget(method, path);
  if (!target) return neutralNotFound();

  if (method !== 'GET') {
    const crossOrigin = rejectCrossOriginRequest(request);
    if (crossOrigin) return crossOrigin;
  }

  const host = requestHost(request.headers);
  if (!host) return neutralNotFound();
  const base = controlPlaneBase();
  if (!base) return reply({ error: 'not_configured' }, 503);

  const token = decodeCachedAccessToken(request.cookies.get(accessTokenCookieName(0))?.value)?.accessToken;
  if (!token) return reply({ error: 'no_access_token' }, 401);

  const body = await outgoingBody(target, method, request);
  if (body === null) return reply({ error: 'bad_request' }, 400);

  let upstream: Response;
  try {
    upstream = await fetch(`${base}/api/webmail-setup/${target}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'x-titanium-host': host,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body }),
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return reply({ error: 'control_plane_unreachable' }, 502);
  }

  if (!PASSED_STATUSES.has(upstream.status)) return reply({ error: 'bad_gateway' }, 502);
  if (upstream.status === 204) return new NextResponse(null, { status: 204, headers: { 'cache-control': 'no-store' } });

  let data: unknown = null;
  try {
    const text = await upstream.text();
    if (text.length <= MAX_UPSTREAM_BODY_CHARS) data = JSON.parse(text);
  } catch {
    data = null;
  }

  if (upstream.status >= 400) {
    const code = isRecord(data) && typeof data.error === 'string' && ERROR_CODE_RE.test(data.error) ? data.error : 'upstream_error';
    return reply({ error: code }, upstream.status);
  }
  if (data === null) return reply({ error: 'bad_gateway' }, 502);
  return reply(data, upstream.status);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const PUT = handle;
export const PATCH = handle;
