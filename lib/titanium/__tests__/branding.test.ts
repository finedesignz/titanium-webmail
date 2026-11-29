// @vitest-environment node
import fs from 'fs';
import path from 'path';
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

import {
  REMOVED_MESSAGE_KEYS,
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
