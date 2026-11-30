// @vitest-environment node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { neutralize, neutralizeTree } from '../../../scripts/titanium/neutralize-static.mjs';
import { VENDOR_RE, allowedRanges, parseAllowList, scanTree } from '../../../scripts/titanium/static-vendor-scan.mjs';
import { VENDOR_WORDS } from '@/lib/titanium/i18n-brand';

// The static output of the image carries no vendor word (MP-05-24): the build step that
// rewrites public/ and .next/static, the scan that gates them, its allow-list, and the
// build config that swaps the admin pages out. The words are assembled here so this file
// is not a finding itself.

const ROOT = path.resolve(__dirname, '../../..');
const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const UPSTREAM = cap(VENDOR_WORDS[0]);
const SERVER = cap(VENDOR_WORDS[1]);

const tmpDirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-static-'));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('neutralize-static: the words a visitor can read in the static files', () => {
  it('turns the service worker fallback notification into neutral wording', () => {
    const source = `showNotification(state.focusNotificationTitle || "${UPSTREAM}", { body: state.focusNotificationBody || "The request was opened in ${UPSTREAM}. Click to bring it to the front." })`;
    const out = neutralize(source);
    expect(out).toContain('|| "Mail"');
    expect(out).toContain('"The request was opened in Mail. Click to bring it to the front."');
    expect(out.match(VENDOR_RE)).toBeNull();
  });

  it('takes the trailing "Mail" or "Webmail" with the name', () => {
    expect(neutralize(`rp: { name: "${UPSTREAM} Webmail" }, product: '${UPSTREAM} Mail'`)).toBe(`rp: { name: "Mail" }, product: 'Mail'`);
    expect(neutralize(`PRODID:-//${UPSTREAM} Mail//${UPSTREAM} Webmail//EN`)).toBe('PRODID:-//Mail//Mail//EN');
  });

  it('writes the server as "the mail server", capitalised at a sentence start', () => {
    expect(neutralize(`// ${SERVER} batches what changes`)).toBe('// The mail server batches what changes');
    expect(neutralize(`so ${SERVER} batches`)).toBe('so the mail server batches');
    expect(neutralize(`// a. ${SERVER} batches`)).toBe('// a. The mail server batches');
    expect(neutralize(`(${SERVER} before 1.0.3)`)).toBe('(The mail server before 1.0.3)');
    expect(neutralize(`only ${SERVER.toUpperCase()} knows`)).toBe('only the mail server knows');
  });

  it('renames the logo files, the upstream site and the repository address', () => {
    const lower = UPSTREAM.toLowerCase();
    expect(neutralize(`"/branding/${UPSTREAM}_Favicon.svg"`)).toBe('"/branding/Mail_Favicon.svg"');
    expect(neutralize(`"https://notifications.relay.${lower}mail.org"`)).toBe('"https://notifications.relay.webmail.invalid"');
    expect(neutralize(`https://github.com/${lower}mail/webmail`)).toBe('https://webmail.invalid/source/webmail');
    expect(neutralize(`The ${lower}mail.org design system: neutral grounds`)).toBe('The default design system: neutral grounds');
    expect(neutralize(`x ${UPSTREAM}'s default`)).toBe("x Mail's default");
  });

  it('keeps lowercase identifiers and everything else as it is', () => {
    const keep = `const key = "${UPSTREAM.toLowerCase()}-settings"; const x = ${UPSTREAM}Foo; const y = 1;`;
    expect(neutralize(keep)).toBe(keep);
  });

  it('leaves the words the allow-list covers, and only those', () => {
    const text = `a:/^${SERVER} Calendar$/; b: "${SERVER} says"; c = "X-${UPSTREAM}-Policy-Scope"`;
    const allow = parseAllowList(`.next/static/** | ${SERVER} Calendar | matched against server data, never shown\n`);
    const out = neutralize(text, allowedRanges(text, '.next/static/chunks/a.js', allow));
    expect(out).toBe(`a:/^${SERVER} Calendar$/; b: "The mail server says"; c = "X-Mail-Policy-Scope"`);
    // The same text in a file the glob does not match is rewritten.
    expect(neutralize(text, allowedRanges(text, 'public/sw.js', allow))).not.toContain(`${SERVER} Calendar`);
  });

  it('rewrites the files that have a word, removes upstream art from public, and leaves binary files alone', () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.mkdirSync(path.join(dir, 'branding'));
    fs.writeFileSync(path.join(dir, 'sw.js'), `// ${UPSTREAM} worker\n`);
    fs.writeFileSync(path.join(dir, 'sub', 'a.js'), 'const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'branding', `${UPSTREAM}_Logo.svg`), '<svg/>');
    fs.writeFileSync(path.join(dir, 'branding', 'keep.svg'), '<svg/>');
    const binary = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(UPSTREAM)]);
    fs.writeFileSync(path.join(dir, 'icon.png'), binary);
    const result = neutralizeTree('public', dir, []);
    expect(result.rewritten).toEqual(['public/sw.js']);
    expect(result.removed).toEqual([`public/branding/${UPSTREAM}_Logo.svg`]);
    expect(fs.existsSync(path.join(dir, 'branding', `${UPSTREAM}_Logo.svg`))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'branding', 'keep.svg'))).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'sw.js'), 'utf8')).toBe('// Mail worker\n');
    expect(fs.readFileSync(path.join(dir, 'icon.png')).equals(binary)).toBe(true);
    expect([...result.replaced.keys()].some((context) => context.includes('worker'))).toBe(true);
    // A tree with nothing left to change is left as it is.
    expect(neutralizeTree('public', dir, []).rewritten).toEqual([]);
  });

  it('is run by the Dockerfile after next build, with the allow-list, and the build context carries what it needs', () => {
    const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf-8');
    const build = dockerfile.indexOf('npx next build');
    const step = dockerfile.indexOf('node scripts/titanium/neutralize-static.mjs scripts/titanium/static-allowlist.txt public=public public=.next/standalone/public .next/static=.next/static');
    expect(build).toBeGreaterThan(-1);
    expect(step).toBeGreaterThan(build);
    expect(step).toBeLessThan(dockerfile.indexOf('node scripts/standalone-guard.mjs'));
    const ignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf-8');
    for (const file of ['brand-catalog-loader.cjs', 'neutralize-static.mjs', 'static-vendor-scan.mjs', 'static-allowlist.txt']) {
      expect(ignore).toContain(`!scripts/titanium/${file}`);
    }
  });
});

describe('static-vendor-scan: the gate on public/ and .next/static', () => {
  it('finds the name and the server as words, the name before an underscore, and the upstream addresses', () => {
    const hits = (text: string) => [...text.matchAll(VENDOR_RE)].map((match) => match[0]);
    expect(hits(`a ${UPSTREAM} b ${SERVER} c ${UPSTREAM.toUpperCase()} d ${SERVER.toUpperCase()}`)).toHaveLength(4);
    expect(hits(`${UPSTREAM}_Logo`)).toEqual([`${UPSTREAM}_`]);
    expect(hits(`https://${UPSTREAM.toLowerCase()}mail.org/docs`)).toHaveLength(1);
    expect(hits(`https://github.com/${UPSTREAM.toLowerCase()}mail/webmail`)).toHaveLength(1);
    expect(hits(`${UPSTREAM.toLowerCase()}-theme ${UPSTREAM}Foo x${SERVER.toLowerCase()}`)).toEqual([]);
  });

  it('fails a tree that has a word and passes it once the allow-list names the file, the text and why', () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'chunks'));
    fs.writeFileSync(path.join(dir, 'chunks', 'a.js'), `x("${UPSTREAM} Thing")`);
    fs.writeFileSync(path.join(dir, 'chunks', 'b.js'), 'x("fine")');
    const bad = scanTree('.next/static', dir, parseAllowList('# nothing allowed\n'));
    expect(bad.files).toBe(2);
    expect(bad.findings).toHaveLength(1);
    expect(bad.findings[0]).toMatchObject({ file: '.next/static/chunks/a.js', word: UPSTREAM, count: 1 });

    const allow = parseAllowList(`.next/static/chunks/*.js | ${UPSTREAM} Thing | an identifier no page shows\n`);
    const good = scanTree('.next/static', dir, allow);
    expect(good.findings).toEqual([]);
    expect(good.allowed).toBe(1);
    expect(allow[0].used).toBe(1);

    // A line for another text or another path does not cover it.
    const other = parseAllowList(`.next/static/chunks/*.js | ${SERVER} | why it stays\npublic/** | ${UPSTREAM} Thing | why it stays\n`);
    expect(scanTree('.next/static', dir, other).findings).toHaveLength(1);

    // A covered text does not excuse the same word elsewhere in the file.
    fs.writeFileSync(path.join(dir, 'chunks', 'a.js'), `x("${UPSTREAM} Thing"); y("${UPSTREAM} again")`);
    const partial = scanTree('.next/static', dir, parseAllowList(`.next/static/chunks/*.js | ${UPSTREAM} Thing | an identifier no page shows\n`));
    expect(partial.findings).toHaveLength(1);
    expect(partial.findings[0].count).toBe(1);
  });

  it('flags a file name that carries a word, and reads no content of a binary file', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, `${UPSTREAM}_Logo.png`), Buffer.concat([Buffer.from([0]), Buffer.from(UPSTREAM)]));
    const found = scanTree('public', dir, []);
    expect(found.findings).toHaveLength(1);
    expect(found.findings[0]).toMatchObject({ word: `${UPSTREAM}_`, sample: '(file name)' });
  });

  it('rejects an allow-list line that is not valid', () => {
    expect(() => parseAllowList(`public/sw.js | ${UPSTREAM}\n`)).toThrow(/line 1/);
    expect(() => parseAllowList(`public/sw.js | ${UPSTREAM} | \n`)).toThrow(/line 1/);
    expect(() => parseAllowList(`# c\npublic/sw.js | ${UPSTREAM} | a | b\n`)).toThrow(/line 2/);
    expect(() => parseAllowList('public/sw.js | no word here | because\n')).toThrow(/vendor word/);
  });

  it('has a committed allow-list that parses, says why on every line, and stays inside the two trees', () => {
    const entries = parseAllowList(fs.readFileSync(path.join(ROOT, 'scripts/titanium/static-allowlist.txt'), 'utf-8'));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.reason.length, entry.text).toBeGreaterThan(20);
      expect(entry.glob.startsWith('.next/static/') || entry.glob.startsWith('public/'), entry.glob).toBe(true);
    }
  });

  it('is what smoke.sh gates the image on, for public and .next/static', () => {
    const smoke = fs.readFileSync(path.join(ROOT, 'scripts/titanium/smoke.sh'), 'utf-8');
    expect(smoke).toContain('static-vendor-scan.mjs');
    expect(smoke).toContain('static-allowlist.txt');
    expect(smoke).toContain('public=');
    expect(smoke).toContain('.next/static=');
    expect(smoke).not.toContain('not gated');
  });
});

describe('admin and setup pages are not built (MP-05-24)', () => {
  const config = fs.readFileSync(path.join(ROOT, 'next.config.ts'), 'utf-8');
  const rules = [...config.matchAll(/NormalModuleReplacementPlugin\(\s*\/(.+)\/,\s*stub\("([^"]+)"\)/g)];

  it('replaces every page and layout of both areas with a stub, and nothing else', () => {
    expect(rules).toHaveLength(2);
    const [pageRule, layoutRule] = rules.map((rule) => new RegExp(rule[1]));
    const pages = [
      'private-next-app-dir/(main)/admin/[[...segments]]/page.tsx',
      '/app/app/(main)/admin/login/page.tsx',
      '/app/app/(main)/admin/change-password/page.tsx',
      'C:\\work\\app\\(main)\\setup\\page.tsx',
    ];
    for (const page of pages) expect(pageRule.test(page), page).toBe(true);
    for (const layout of ['private-next-app-dir/(main)/admin/layout.tsx', '/app/app/(main)/setup/layout.tsx']) {
      expect(layoutRule.test(layout), layout).toBe(true);
    }
    for (const kept of [
      'private-next-app-dir/(main)/about/page.tsx',
      '/app/app/(main)/device-setup/page.tsx',
      '/app/app/(main)/[locale]/page.tsx',
      '/app/app/(main)/layout.tsx',
      '/app/app/(main)/admin/_pages/auth.tsx',
      '/app/app/(main)/admin/_layout-client.tsx',
    ]) {
      expect(pageRule.test(kept) || layoutRule.test(kept), kept).toBe(false);
    }
  });

  it('points at stubs that exist, and applies them in no Lite build', () => {
    for (const rule of rules) expect(fs.existsSync(path.join(ROOT, rule[2])), rule[2]).toBe(true);
    expect(config).toMatch(/if \(!isLite\) \{\s*config\.module\.rules\.push[\s\S]*?NormalModuleReplacementPlugin\(/);
  });

  it('answers a page with the framework 404 and a layout with its children', async () => {
    const { default: DeniedPage } = await import('@/lib/titanium/denied-page');
    const { default: DeniedLayout } = await import('@/lib/titanium/denied-layout');
    expect(() => DeniedPage()).toThrow();
    expect(DeniedLayout({ children: 'child' })).toBe('child');
  });
});

describe('response headers name no vendor (MP-05-24)', () => {
  it('sends no X-Powered-By, names the build header neutrally, and the smoke test checks the headers of the login page, an API answer and a chunk', () => {
    const config = fs.readFileSync(path.join(ROOT, 'next.config.ts'), 'utf-8');
    expect(config).toContain('poweredByHeader: false');
    expect(config.toLowerCase()).not.toContain('"x-powered-by"');
    expect(config).toContain('{ key: "X-Build", value: buildId }');
    const smoke = fs.readFileSync(path.join(ROOT, 'scripts/titanium/smoke.sh'), 'utf-8');
    expect(smoke).toContain('response_headers_clean');
    for (const target of ['/login', '/api/config', 'chunk_path']) expect(smoke).toContain(target);
  });

  it('keeps the service worker reading the build header under its new name', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf-8');
    expect(sw).toContain('response.headers.get("x-build")');
  });
});
