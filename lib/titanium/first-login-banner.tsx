import { cookies } from 'next/headers';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { FirstLoginBannerView } from '@/lib/titanium/device-setup';

/**
 * Titanium Webmail: the first-login prompt, rendered by the root layout.
 *
 * Server component: it draws nothing for a visitor with no sign-in cookie (the
 * login page and every signed-out page make no setup call). For a signed-in
 * one, FirstLoginBannerView asks the control plane whether to show itself.
 */
export async function FirstLoginBanner() {
  const signedIn = (await cookies()).has(refreshTokenCookieName(0));
  return signedIn ? <FirstLoginBannerView /> : null;
}
