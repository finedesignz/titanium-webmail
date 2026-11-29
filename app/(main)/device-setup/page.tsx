import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { requestProductName } from '@/lib/titanium/branding';
import { DeviceSetupPanel } from '@/lib/titanium/device-setup';
import { setupText } from '@/lib/titanium/setup-api';

// Not localized (like /about and /open-link): the proxy skips the locale
// middleware for this path. Signed-in users only: without the refresh-token
// cookie of the primary sign-in the visitor is sent to the sign-in page.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const name = (await requestProductName()) ?? 'Webmail';
  return { title: `${setupText('page.title')} - ${name}` };
}

export default async function DeviceSetupPage() {
  if (!(await cookies()).has(refreshTokenCookieName(0))) redirect('/login');
  return (
    <main className="mx-auto max-w-2xl px-6 py-10 text-foreground" data-testid="device-setup-page">
      <DeviceSetupPanel />
    </main>
  );
}
