/**
 * Titanium Webmail: which host a request is for.
 *
 * The host picks the brand, the SSO redirect_uri and the JMAP origin, so it
 * must not be forgeable. It comes from the Host header only. X-Forwarded-Host
 * is honoured only when the caller names the peer address the request came
 * from and that address is listed in TITANIUM_EDGE_ADDRS (comma separated).
 * Next route handlers and the proxy see no socket address, so no caller passes
 * one today and the edge must preserve Host. Env is read inside functions.
 */

type HeadersLike = { get(name: string): string | null };

// Plain hostnames only: no IP literals, schemes, paths, userinfo or wildcards.
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

/** A host header value as one lowercase hostname without port or trailing dot, or null when it is not a plain hostname. */
export function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const host = raw.trim().toLowerCase().replace(/:\d{1,5}$/, '').replace(/\.+$/, '');
  if (!host || host.length > 253 || !HOST_RE.test(host)) return null;
  return host;
}

function edgeAddrs(): string[] {
  return (process.env.TITANIUM_EDGE_ADDRS ?? '')
    .split(',')
    .map((addr) => addr.trim())
    .filter(Boolean);
}

/**
 * The normalized host the request is for, or null when it names none that is
 * valid. A trusted-edge X-Forwarded-Host that is present but invalid gives
 * null as well, never a fall back to the Host header.
 */
export function requestHost(headers: HeadersLike, peerAddr: string | null = null): string | null {
  if (peerAddr && edgeAddrs().includes(peerAddr)) {
    const forwarded = headers.get('x-forwarded-host');
    if (forwarded) return normalizeHost(forwarded.split(',')[0]);
  }
  return normalizeHost(headers.get('host'));
}

/** The control plane base URL (TITANIUM_CONTROL_PLANE_URL) without a trailing slash, or null when unset. */
export function controlPlaneBase(): string | null {
  const base = (process.env.TITANIUM_CONTROL_PLANE_URL ?? '').trim().replace(/\/+$/, '');
  return base || null;
}
