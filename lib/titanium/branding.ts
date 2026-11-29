/**
 * Titanium Webmail: the brand of the request being served.
 *
 * One place that turns the request's host into the control plane's brand
 * (lib/titanium/resolver.ts, cached 60 s). Layout, manifest, OG image, PWA icon
 * and the message catalogs all read the brand here, so there is exactly one
 * source and no admin-config or built-in default to fall back on.
 */

import { headers } from 'next/headers';
import type { DomainBrandingEntry } from '@/lib/admin/domain-branding';
import { requestHost } from '@/lib/titanium/host';
import { resolveWebmailBranding } from '@/lib/titanium/resolver';
import { brandMessages, NEUTRAL_PRODUCT_NAME } from '@/lib/titanium/i18n-brand';

type HeadersLike = { get(name: string): string | null };

/** The upstream-shaped branding of the request's host, or null when it is not a resolvable webmail host. */
export async function requestBranding(requestHeaders?: HeadersLike): Promise<DomainBrandingEntry | null> {
  return resolveWebmailBranding(requestHost(requestHeaders ?? (await headers())));
}

/** The brand's product name for the request, or null when the host is not a resolvable webmail host. */
export async function requestProductName(requestHeaders?: HeadersLike): Promise<string | null> {
  return (await requestBranding(requestHeaders))?.appName || null;
}

/**
 * A brand asset URL the server can fetch. The resolver may give a path
 * ("/brand-assets/logo.svg"), which the edge serves on the brand host itself;
 * the server-side image routes fetch it from there over https. Absolute URLs
 * are returned unchanged.
 */
export function brandAssetUrl(requestHeaders: HeadersLike, url: string): string {
  if (!url.startsWith('/') || url.startsWith('//')) return url;
  const host = requestHost(requestHeaders);
  return host ? `https://${host}${url}` : url;
}

/**
 * `messages` branded for the request's host. The proxy gate has already
 * answered a neutral 404 for any host that is not a resolvable webmail host,
 * so the brand is there; if the cached answer expired and the control plane is
 * down in the instant between the gate and here, the vendor words are still
 * replaced, with a neutral name, never shown.
 */
export async function brandRequestMessages(messages: Record<string, unknown>, locale: string): Promise<Record<string, unknown>> {
  const name = (await requestProductName()) ?? NEUTRAL_PRODUCT_NAME;
  return brandMessages(messages, name, locale);
}
