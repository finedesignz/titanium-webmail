// @vitest-environment node
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'use-intl/core';

// Brand flows from the resolver into the message catalogs, the manifest and the
// page metadata. The control plane is a fetch stub; every locale file in the
// tree goes through the same branding the server applies at request time.

vi.mock('@/lib/logger', () => ({
  configureLogger: vi.fn(),
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ host: 'w.a.test' })),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));
// The image routes: no shared store, and the logo fetch is observed.
vi.mock('@/lib/admin/render-cache', () => ({
  renderCache: () => {
    const entries = new Map<string, Blob>();
    return {
      has: (key: string) => entries.has(key),
      get: (key: string) => entries.get(key),
      set: (key: string, value: Blob) => void entries.set(key, value),
      get size() {
        return entries.size;
      },
    };
  },
}));
const fetchedLogos = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/admin/branding-asset', () => ({
  fetchBrandingAsset: vi.fn(async (url: string) => {
    fetchedLogos.push(url);
    return sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 200, g: 20, b: 20, alpha: 1 } } }).png().toBuffer();
  }),
}));

import {
  PRODUCT_TOKEN,
  REMOVED_MESSAGE_KEYS,
  SERVER_TOKEN,
  VENDOR_WORDS,
  brandMessages,
  brandMessagesReport,
  findVendorWords,
} from '@/lib/titanium/i18n-brand';
import { mergeMessages } from '@/i18n/merge-messages';
import { productName } from '@/lib/product-name';
import { requestBranding, requestProductName } from '@/lib/titanium/branding';
import { resetResolverCache } from '@/lib/titanium/resolver';
import manifest from '@/app/manifest';
import { GET as ogImage } from '@/app/api/og-image/route';
import { GET as pwaIcon } from '@/app/api/pwa-icon/[size]/route';
import AboutPage from '@/app/(main)/about/page';
import { DEFAULT_SOURCE_CODE_URL, SourceLink, sourceCodeHref, sourceFileHref } from '@/lib/titanium/source-link';
import { stripSoftwareHeaders } from '@/lib/titanium/mail-headers';
import { DENIED_PATH_PREFIXES, isDeniedPath, titaniumGate } from '@/lib/titanium/gate';
import { CONTROL_PLANE, json, resolverBody, stubFetch, stubTitaniumEnv } from './fixtures';

type Messages = Record<string, unknown>;

const ROOT = path.resolve(__dirname, '../../..');
const LOCALES_DIR = path.join(ROOT, 'locales');
const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const [UPSTREAM, SERVER] = VENDOR_WORDS.map(cap) as [string, string];
const NAME = 'Acme Mail';

function shippedLocales(): string[] {
  return fs
    .readdirSync(LOCALES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(LOCALES_DIR, entry.name, 'common.json')))
    .map((entry) => entry.name)
    .sort();
}

function readJson(locale: string, file: string): Messages {
  const full = path.join(LOCALES_DIR, locale, file);
  return fs.existsSync(full) ? (JSON.parse(fs.readFileSync(full, 'utf-8')) as Messages) : {};
}

function valueAt(messages: Messages, dotted: string): unknown {
  return dotted.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Messages)[part] : undefined), messages);
}

describe('i18n-brand: every shipped locale', () => {
  const locales = shippedLocales();

  it('counts the locale files in the tree and matches the count recorded in TITANIUM.md', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'TITANIUM.md'), 'utf-8');
    const recorded = /Shipped locales \(counted from the tree\):\s*(\d+)/.exec(doc);
    expect(recorded, 'TITANIUM.md must record "Shipped locales (counted from the tree): N"').not.toBeNull();
    expect(locales.length).toBe(Number(recorded![1]));
    expect(locales).toContain('en');
  });

  it.each(locales)('%s: no vendor word survives and no key needs dropping beyond the removed list', (locale) => {
    const english = mergeMessages(readJson('en', 'common.json'), readJson('en', 'plain.json'));
    const own = mergeMessages(readJson(locale, 'common.json'), readJson(locale, 'plain.json'));
    // The shapes the server hands out: the locale alone, and English under it.
    for (const catalog of [own, locale === 'en' ? own : mergeMessages(english, own)]) {
      const { messages, residual } = brandMessagesReport(catalog, NAME, locale);
      expect(residual).toEqual([]);
      expect(findVendorWords(messages)).toEqual([]);
      for (const key of REMOVED_MESSAGE_KEYS) expect(valueAt(messages, key), `${key} in ${locale}`).toBeUndefined();
    }
  });

  it('names the brand where upstream named the product (English)', () => {
    const branded = brandMessages(readJson('en', 'common.json'), NAME, 'en');
    expect(valueAt(branded, 'demo_welcome.title')).toBe(`Welcome to ${NAME}`);
    expect(String(valueAt(branded, 'settings.advanced.about.title'))).toBe(NAME);
    expect(String(valueAt(branded, 'settings.notifications.push.description'))).toContain(`via the ${NAME} push relay`);
  });

  it('removes the keys listed in TITANIUM.md and only those listed there', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'TITANIUM.md'), 'utf-8');
    for (const key of REMOVED_MESSAGE_KEYS) expect(doc).toContain(`\`${key}\``);
    const raw = readJson('en', 'common.json');
    for (const key of REMOVED_MESSAGE_KEYS) expect(valueAt(raw, key), `${key} exists upstream`).toBeDefined();
  });
});

describe('brand-catalog-loader: the catalogs the build ships carry tokens, not vendor words (MP-05-24)', () => {
  const locales = shippedLocales();
  // The webpack loader is plain CommonJS (it runs inside the build): loaded, not imported.
  const loader = createRequire(__filename)(path.join(ROOT, 'scripts/titanium/brand-catalog-loader.cjs')) as {
    (this: object, source: string): string;
    tokenizeMessages: (messages: Messages) => Messages;
    PRODUCT_TOKEN: string;
    SERVER_TOKEN: string;
    REMOVED_MESSAGE_KEYS: string[];
  };

  it('agrees with i18n-brand.ts on the two tokens and the removed keys', () => {
    expect(loader.PRODUCT_TOKEN).toBe(PRODUCT_TOKEN);
    expect(loader.SERVER_TOKEN).toBe(SERVER_TOKEN);
    expect(loader.REMOVED_MESSAGE_KEYS).toEqual([...REMOVED_MESSAGE_KEYS]);
  });

  it('is applied by next.config.ts to the common and plain catalogs of every locale, never to a Lite build', () => {
    const config = fs.readFileSync(path.join(ROOT, 'next.config.ts'), 'utf-8');
    expect(config).toContain('scripts/titanium/brand-catalog-loader.cjs');
    const rule = /test:\s*(\/\[.+\/),/.exec(config);
    expect(rule, 'the loader rule in next.config.ts').not.toBeNull();
    const test = new RegExp(rule![1].slice(1, -1));
    for (const locale of locales) {
      for (const file of ['common.json', 'plain.json']) expect(test.test(`/app/locales/${locale}/${file}`), `${locale}/${file}`).toBe(true);
    }
    expect(test.test('/app/locales/en/other.json')).toBe(false);
    expect(config).toMatch(/if \(!isLite\) \{\s*config\.module\.rules\.push/);
  });

  it.each(locales)('%s: the loader output has no vendor word, and branding it gives what branding the raw file gives', (locale) => {
    for (const file of ['common.json', 'plain.json']) {
      const raw = readJson(locale, file);
      const shipped = JSON.parse(loader.call({}, JSON.stringify(raw))) as Messages;
      expect(findVendorWords(shipped), `${locale}/${file} as shipped`).toEqual([]);
      for (const key of REMOVED_MESSAGE_KEYS) expect(valueAt(shipped, key), `${key} in ${locale}`).toBeUndefined();
      for (const name of [NAME, 'Acme {Mail}', "O'Brien <Mail>", 'acme']) {
        expect(brandMessages(shipped, name, locale), `${locale}/${file} with ${name}`).toEqual(brandMessages(raw, name, locale));
      }
    }
  });

  it('puts a token where the English catalog names the product, and nothing else changes', () => {
    const shipped = loader.tokenizeMessages(readJson('en', 'common.json'));
    expect(valueAt(shipped, 'demo_welcome.title')).toBe(`Welcome to ${PRODUCT_TOKEN}`);
    expect(String(valueAt(shipped, 'settings.advanced.about.title'))).toBe(PRODUCT_TOKEN);
    expect(valueAt(shipped, 'login.title')).toBe(valueAt(readJson('en', 'common.json'), 'login.title'));
  });

  it('turns a token into the brand, capitalises the server term at a sentence start and quotes ICU syntax', () => {
    const out = brandMessages({ a: `${PRODUCT_TOKEN} is up`, b: `${SERVER_TOKEN} is down. ${SERVER_TOKEN} again`, c: `{n} x ${PRODUCT_TOKEN}` }, "O'Brien", 'en') as Messages;
    expect(out.a).toBe("O'Brien is up");
    expect(out.b).toBe("The mail server is down. The mail server again");
    expect(out.c).toBe("{n} x O''Brien");
    expect(brandMessages({ b: `${SERVER_TOKEN} runs` }, 'Acme', 'de')).toEqual({ b: 'Acme runs' });
  });
});

describe('i18n-brand: wording and placeholders', () => {
  const make = (value: string): Messages => ({ box: { text: value } });

  it('replaces the product name and the server name, with a capital at a sentence start', () => {
    const out = brandMessages(
      make(`${UPSTREAM} Mail is open. ${SERVER} does not send as you; ask in ${SERVER}'s settings.`),
      NAME,
      'en',
    ) as { box: { text: string } };
    expect(out.box.text).toBe(`${NAME} is open. The mail server does not send as you; ask in the mail server's settings.`);
  });

  it('uses the brand name for the server name outside English', () => {
    const out = brandMessages(make(`${SERVER} ist aktiv`), NAME, 'de') as { box: { text: string } };
    expect(out.box.text).toBe(`${NAME} ist aktiv`);
  });

  it('keeps ICU placeholders and plural forms working', () => {
    const messages = brandMessages(
      make(`${UPSTREAM} found {count, plural, one {# message} other {# messages}} for {user}`),
      NAME,
      'en',
    );
    const t = createTranslator({ locale: 'en', messages: messages as never, namespace: 'box' as never });
    expect((t as unknown as (key: string, values: Record<string, unknown>) => string)('text', { count: 3, user: 'Sam' })).toBe(
      `${NAME} found 3 messages for Sam`,
    );
  });

  it('quotes a brand name that carries ICU syntax so the message still renders as typed', () => {
    const messages = brandMessages(make(`${UPSTREAM} has {count} items`), "Acme's {Mail}", 'en');
    const t = createTranslator({ locale: 'en', messages: messages as never, namespace: 'box' as never });
    expect((t as unknown as (key: string, values: Record<string, unknown>) => string)('text', { count: 2 })).toBe(
      "Acme's {Mail} has 2 items",
    );
  });

  it('leaves a plain message without ICU syntax unquoted', () => {
    const out = brandMessages(make(`Open ${UPSTREAM}`), "Acme's Mail", 'en') as { box: { text: string } };
    expect(out.box.text).toBe("Open Acme's Mail");
  });

  it('drops a value that still names a vendor after replacement and reports its key', () => {
    const report = brandMessagesReport(make(`see https://${VENDOR_WORDS[0]}mail.example/docs`), NAME, 'en');
    expect(report.residual).toEqual(['box.text']);
    expect(report.messages).toEqual({ box: {} });
  });

  it('does not modify its input', () => {
    const input = make(`${UPSTREAM}`);
    brandMessages(input, NAME, 'en');
    expect(input).toEqual(make(`${UPSTREAM}`));
  });

  it('falls back to a neutral word for an empty name, never to a vendor word', () => {
    const out = brandMessages(make(`${UPSTREAM}`), '  ', 'en') as { box: { text: string } };
    expect(out.box.text).toBe('Webmail');
  });
});

describe('the request brand reaches the manifest and the page name', () => {
  beforeEach(() => {
    stubTitaniumEnv();
    resetResolverCache();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const serve = () =>
    stubFetch({
      [`${CONTROL_PLANE}/api/brand/resolve`]: (url) => json(resolverBody(url.searchParams.get('host') ?? '', 'webmail')),
    });

  it('resolves the product name and branding of the request host', async () => {
    serve();
    expect(await requestProductName()).toBe(NAME);
    const entry = await requestBranding();
    expect(entry?.appName).toBe(NAME);
    expect(entry?.pwaIconUrl).toBe('/brand-assets/acme.svg');
  });

  it('names the manifest, its icons and its short name after the brand and offers no upstream screenshots', async () => {
    serve();
    const result = await manifest();
    expect(result.name).toBe(NAME);
    expect(result.short_name).toBe(NAME);
    expect(JSON.stringify(result)).not.toMatch(new RegExp(VENDOR_WORDS.join('|'), 'i'));
    expect(result.icons?.map((icon) => icon.src)).toContain('/api/pwa-icon/192');
    expect(result.screenshots).toBeUndefined();
  });

  it('gives a brand without a logo no icons at all', async () => {
    stubFetch({
      [`${CONTROL_PLANE}/api/brand/resolve`]: (url) => json(resolverBody(url.searchParams.get('host') ?? '', 'webmail', { logoUrl: '' })),
    });
    const result = await manifest();
    expect(result.name).toBe(NAME);
    expect(result.icons).toEqual([]);
  });

  it('answers with no brand when the host is not a resolvable webmail host', async () => {
    stubFetch({ [`${CONTROL_PLANE}/api/brand/resolve`]: () => json({ error: 'not_found' }, 404) });
    expect(await requestBranding()).toBeNull();
    expect(await requestProductName()).toBeNull();
  });

  it('reads the product name without any vendor fallback', () => {
    expect(productName(undefined)).toBe('Webmail');
    expect(productName('')).toBe('Webmail');
    expect(productName(NAME)).toBe(NAME);
  });
});

describe('source link (AGPL section 13)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('points at SOURCE_CODE_URL at GIT_COMMIT', () => {
    vi.stubEnv('SOURCE_CODE_URL', 'https://git.example.test/acme/webmail/');
    vi.stubEnv('GIT_COMMIT', 'ABCDEF1234567890abcdef1234567890abcdef12');
    expect(sourceCodeHref()).toBe('https://git.example.test/acme/webmail/tree/abcdef1234567890abcdef1234567890abcdef12');
    expect(sourceFileHref('LICENSE')).toBe('https://git.example.test/acme/webmail/blob/abcdef1234567890abcdef1234567890abcdef12/LICENSE');
  });

  it('links to SOURCE_CODE_URL alone while GIT_COMMIT is unset or not a commit, and is never empty', () => {
    vi.stubEnv('SOURCE_CODE_URL', 'https://git.example.test/acme/webmail');
    vi.stubEnv('GIT_COMMIT', '');
    expect(sourceCodeHref()).toBe('https://git.example.test/acme/webmail');
    vi.stubEnv('GIT_COMMIT', 'unknown');
    expect(sourceCodeHref()).toBe('https://git.example.test/acme/webmail');
    vi.stubEnv('SOURCE_CODE_URL', '');
    expect(sourceCodeHref()).toBe(DEFAULT_SOURCE_CODE_URL);
    vi.stubEnv('SOURCE_CODE_URL', 'javascript:alert(1)');
    expect(sourceCodeHref()).toBe(DEFAULT_SOURCE_CODE_URL);
  });

  it('renders a visible link for every visitor, with the exact commit in its href', () => {
    vi.stubEnv('SOURCE_CODE_URL', 'https://git.example.test/acme/webmail');
    vi.stubEnv('GIT_COMMIT', '0123456789abcdef0123456789abcdef01234567');
    const html = renderToStaticMarkup(createElement(SourceLink));
    expect(html).toContain('href="https://git.example.test/acme/webmail/tree/0123456789abcdef0123456789abcdef01234567"');
    expect(html).toContain('>Source<');
    // print:hidden only drops it from paper; on screen it is never hidden, collapsed or visually removed.
    expect(html).not.toMatch(/(?:^|[\s"])(?:hidden|invisible|sr-only)(?:[\s"])|display:\s*none/);
  });

  it('is rendered by the root layout, which wraps the login page and every signed-in page', () => {
    const layout = fs.readFileSync(path.join(ROOT, 'app/(main)/layout.tsx'), 'utf-8');
    expect(layout).toMatch(/\{children\}\s*<SourceLink \/>/);
  });

  it('is what /api/config offers as the source URL', () => {
    const route = fs.readFileSync(path.join(ROOT, 'app/api/config/route.ts'), 'utf-8');
    expect(route).toMatch(/sourceCodeUrl:\s*sourceCodeHref\(\)/);
  });
});

describe('about page', () => {
  beforeEach(() => {
    stubTitaniumEnv();
    resetResolverCache();
    vi.stubEnv('SOURCE_CODE_URL', 'https://git.example.test/acme/webmail');
    vi.stubEnv('GIT_COMMIT', '0123456789abcdef0123456789abcdef01234567');
    stubFetch({
      [`${CONTROL_PLANE}/api/brand/resolve`]: (url) => json(resolverBody(url.searchParams.get('host') ?? '', 'webmail')),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('shows the product name, the based-on line, the licence and NOTICE links and the exact source link', async () => {
    const html = renderToStaticMarkup(await AboutPage());
    expect(html).toContain('<h1');
    expect(html).toContain(NAME);
    expect(html).toContain(`Based on ${UPSTREAM} Webmail`);
    expect(html).toContain('AGPL-3.0');
    expect(html).toContain('href="https://git.example.test/acme/webmail/tree/0123456789abcdef0123456789abcdef01234567"');
    expect(html).toContain('href="https://git.example.test/acme/webmail/blob/0123456789abcdef0123456789abcdef01234567/LICENSE"');
    expect(html).toContain('href="https://git.example.test/acme/webmail/blob/0123456789abcdef0123456789abcdef01234567/NOTICE"');
  });

  it('is served without the locale middleware', () => {
    const proxySource = fs.readFileSync(path.join(ROOT, 'proxy.ts'), 'utf-8');
    expect(proxySource).toMatch(/isAboutRoute\s*=\s*pathname === '\/about'/);
    expect(proxySource).toMatch(/!isAboutRoute\s*&&/);
  });
});

describe('OG image and PWA icon', () => {
  beforeEach(() => {
    stubTitaniumEnv();
    resetResolverCache();
    fetchedLogos.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const request = (route: string, host = 'w.a.test') =>
    new NextRequest(`https://${host}${route}`, { headers: { host } });
  const resolveWith = (brand: Record<string, unknown>, kind = 'webmail') =>
    stubFetch({
      [`${CONTROL_PLANE}/api/brand/resolve`]: (url) => json(resolverBody(url.searchParams.get('host') ?? '', kind, brand)),
    });

  it('renders the OG card from the brand logo fetched from the brand host, as a 1200x630 PNG', async () => {
    resolveWith({ logoUrl: '/brand-assets/acme.svg' });
    const response = await ogImage(request('/api/og-image'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 630]);
    expect(fetchedLogos).toEqual(['https://w.a.test/brand-assets/acme.svg']);
  });

  it('renders the PWA icon from the brand logo at the asked size', async () => {
    resolveWith({ logoUrl: 'https://cdn.acme.test/logo.svg' });
    const response = await pwaIcon(request('/api/pwa-icon/192'), { params: Promise.resolve({ size: '192' }) });
    expect(response.status).toBe(200);
    const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([192, 192]);
    expect(fetchedLogos).toEqual(['https://cdn.acme.test/logo.svg']);
  });

  it('serves no card and no icon for a brand without a logo: the upstream artwork is never offered', async () => {
    resolveWith({ logoUrl: '' });
    expect((await ogImage(request('/api/og-image'))).status).toBe(404);
    expect((await pwaIcon(request('/api/pwa-icon/512'), { params: Promise.resolve({ size: '512' }) })).status).toBe(404);
    expect(fetchedLogos).toEqual([]);
  });

  it('serves nothing for a host that is not a webmail host', async () => {
    resolveWith({}, 'login');
    expect((await ogImage(request('/api/og-image'))).status).toBe(404);
    expect((await pwaIcon(request('/api/pwa-icon/180'), { params: Promise.resolve({ size: '180' }) })).status).toBe(404);
  });
});

describe('outgoing mail headers', () => {
  it('removes X-Mailer and User-Agent properties, whatever case or form, and keeps the rest', () => {
    const create = {
      subject: 'Hello',
      'header:X-Mailer:asText': `${UPSTREAM} Webmail 1.0`,
      'header:x-mailer': 'anything',
      'header:User-Agent:asText': SERVER,
      'header:X-Priority:asText': '1 (Highest)',
      'header:List-Id:asText': '<x.test>',
    };
    const out = stripSoftwareHeaders(create);
    expect(out).toBe(create);
    expect(Object.keys(out).sort()).toEqual(['header:List-Id:asText', 'header:X-Priority:asText', 'subject']);
  });

  it('is applied to the message the client sends, and the composer sets no such header itself', () => {
    const client = fs.readFileSync(path.join(ROOT, 'lib/jmap/client.ts'), 'utf-8');
    expect(client).toMatch(/stripSoftwareHeaders\(emailCreate\)/);
    expect(client).not.toMatch(/header:X-Mailer|header:User-Agent/i);
  });
});

describe('Settings > Security is not offered (W15)', () => {
  it('has no Security entry in the settings navigation and does not render the upstream page', () => {
    const nav = fs.readFileSync(path.join(ROOT, 'components/settings/settings-app.tsx'), 'utf-8');
    expect(nav).not.toMatch(/id:\s*'security'/);
    expect(nav).not.toMatch(/AccountSecuritySettings/);
  });

  it('answers 404 for the upstream route, with or without a locale, on any host', async () => {
    expect(DENIED_PATH_PREFIXES).toContain('/settings/security');
    for (const route of ['/settings/security', '/en/settings/security', '/settings/security/devices', '/SETTINGS/Security']) {
      expect(isDeniedPath(route), route).toBe(true);
      const response = await titaniumGate(new NextRequest(`https://w.a.test${route}`, { headers: { host: 'w.a.test' } }), route);
      expect(response?.status, route).toBe(404);
    }
    expect(isDeniedPath('/settings')).toBe(false);
    expect(isDeniedPath('/settings/privacy')).toBe(false);
  });
});
