// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { inScope, scanText, settingsNavFindings } from '../../../scripts/titanium/vendor-guard.mjs';
import { VENDOR_WORDS } from '@/lib/titanium/i18n-brand';

// The CI guard that keeps vendor words out of rendered sources. The words are
// assembled here so this file is not a finding itself.

const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const UPSTREAM = cap(VENDOR_WORDS[0]);
const SERVER = cap(VENDOR_WORDS[1]);

describe('vendor guard: what counts as a vendor word in a rendered source', () => {
  it('flags the name as text, in a string and in an attribute', () => {
    expect(scanText(`<p>Welcome to ${UPSTREAM}</p>`)).toHaveLength(1);
    expect(scanText(`const label = 'Powered by ${SERVER}';`)).toHaveLength(1);
    expect(scanText(`<img alt="${UPSTREAM} Mail" />`)).toHaveLength(1);
    expect(scanText(`const name = "${UPSTREAM.toUpperCase()}";`)).toHaveLength(1);
  });

  it('flags the logo files and the upstream links', () => {
    expect(scanText(`const logo = '/branding/${UPSTREAM}_Logo_Color.svg';`)).toHaveLength(1);
    expect(scanText(`const docs = 'https://${UPSTREAM.toLowerCase()}mail.org/docs';`)).toHaveLength(1);
    expect(scanText(`const repo = 'https://github.com/${UPSTREAM.toLowerCase()}mail/webmail';`)).toHaveLength(1);
  });

  it('reports the line number, also after a string that holds a URL', () => {
    const hits = scanText(`const a = 1;\nconst url = "https://example.test"; const n = "${SERVER}";\n`);
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(2);
  });

  it('ignores comments, import lines and identifiers', () => {
    expect(scanText(`// uses ${UPSTREAM} here`)).toEqual([]);
    expect(scanText(`const x = 1; // ${SERVER} note`)).toEqual([]);
    expect(scanText(`/* ${UPSTREAM}\n   ${SERVER} */\nconst y = 2;`)).toEqual([]);
    expect(scanText(`{/* ${UPSTREAM} */}`)).toEqual([]);
    expect(scanText(`import { use${SERVER}Admin } from '@/lib/${SERVER.toLowerCase()}/admin';`)).toEqual([]);
    expect(scanText(`const admin = use${SERVER}Admin();`)).toEqual([]);
    expect(scanText(`type ${SERVER}Credentials = {};`)).toEqual([]);
    expect(scanText(`localStorage.removeItem('${UPSTREAM.toLowerCase()}-demo-seed');`)).toEqual([]);
    expect(scanText(`const on = process.env.NEXT_PUBLIC_${UPSTREAM.toUpperCase()}_DESKTOP === '1';`)).toEqual([]);
    expect(scanText(`'urn:${SERVER.toLowerCase()}:jmap'`)).toEqual([]);
  });
});

describe('vendor guard: scope', () => {
  it('reads components, localized pages, the manifest, the brand image routes and the fork code', () => {
    for (const file of [
      'components/email/email-viewer.tsx',
      'app/(main)/[locale]/login/page.tsx',
      'app/(main)/layout.tsx',
      'app/manifest.ts',
      'app/api/og-image/route.ts',
      'app/api/pwa-icon/[size]/route.ts',
      'lib/titanium/gate.ts',
      'public/offline.html',
    ]) {
      expect(inScope(file), file).toBe(true);
    }
  });

  it('leaves out tests, stories, the denied admin and setup pages and sources that render nothing', () => {
    for (const file of [
      'components/email/__tests__/email-viewer.test.tsx',
      'components/ui/button.stories.tsx',
      'app/(main)/admin/_pages/auth.tsx',
      'app/(main)/setup/page.tsx',
      'components/admin/admin-shell.tsx',
      'app/api/admin/auth/route.ts',
      'lib/jmap/client.ts',
      'public/sw.js',
    ]) {
      expect(inScope(file), file).toBe(false);
    }
  });
});

describe('vendor guard: settings navigation (W15)', () => {
  it('fails when the upstream Security entry or page comes back', () => {
    expect(settingsNavFindings(`    { id: 'security' as Tab, label: 'x' },`)).toHaveLength(1);
    expect(settingsNavFindings(`{effectiveActiveTab === 'x' && <AccountSecuritySettings />}`)).toHaveLength(1);
  });

  it('passes the navigation without it, comments included', () => {
    expect(settingsNavFindings(`// id: 'security' was here\n{ id: 'privacy' },`)).toEqual([]);
  });
});
