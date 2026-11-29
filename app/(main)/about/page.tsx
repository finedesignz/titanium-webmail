import type { Metadata } from 'next';
import { requestProductName } from '@/lib/titanium/branding';
import { sourceCodeHref, sourceFileHref } from '@/lib/titanium/source-link';

// Not localized (like /open-link and /connector): the proxy skips the locale
// middleware for this path. The page is the one place that names the upstream
// project, as the AGPL-3.0 licence and its attribution require.

export const dynamic = 'force-dynamic';

const UPSTREAM_NAME = 'Bulwark Webmail';
const UPSTREAM_URL = 'https://github.com/bulwarkmail/webmail';

export async function generateMetadata(): Promise<Metadata> {
  const name = (await requestProductName()) ?? 'Webmail';
  return { title: `About ${name}` };
}

const linkClass = 'underline underline-offset-2 text-primary hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring';

export default async function AboutPage() {
  const name = (await requestProductName()) ?? 'Webmail';
  const source = sourceCodeHref();

  return (
    <main className="mx-auto max-w-2xl px-6 py-10 text-foreground" data-testid="about-page">
      <h1 className="text-2xl font-semibold">{name}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Based on {UPSTREAM_NAME}.
      </p>

      <section className="mt-8 space-y-3 text-sm leading-relaxed">
        <h2 className="text-base font-semibold">Free software</h2>
        <p>
          {name} is free software, licensed under the GNU Affero General Public License, version 3 only
          (AGPL-3.0). You may use, study, change and share it under that licence. Everyone who uses this
          service over a network may get the complete source code of the version running now.
        </p>
        <ul className="list-disc ps-5 space-y-1">
          <li>
            <a className={linkClass} href={source} rel="noopener noreferrer" data-testid="about-source">
              Source code of this version
            </a>
          </li>
          <li>
            <a className={linkClass} href={sourceFileHref('LICENSE')} rel="noopener noreferrer" data-testid="about-license">
              AGPL-3.0 licence text
            </a>
          </li>
          <li>
            <a className={linkClass} href={sourceFileHref('NOTICE')} rel="noopener noreferrer" data-testid="about-notice">
              NOTICE (copyright and third-party licences)
            </a>
          </li>
        </ul>
      </section>

      <section className="mt-8 space-y-3 text-sm leading-relaxed">
        <h2 className="text-base font-semibold">Origin</h2>
        <p>
          This is a modified version of {UPSTREAM_NAME} (
          <a className={linkClass} href={UPSTREAM_URL} rel="noopener noreferrer">{UPSTREAM_URL}</a>
          ). The modifications are listed in the source, in the file TITANIUM.md.
        </p>
      </section>
    </main>
  );
}
