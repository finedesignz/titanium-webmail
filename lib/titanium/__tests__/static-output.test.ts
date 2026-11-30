// @vitest-environment node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { neutralize, neutralizeTree } from '../../../scripts/titanium/neutralize-public.mjs';
import { VENDOR_RE, parseAllowList, scanTree } from '../../../scripts/titanium/static-vendor-scan.mjs';
import { VENDOR_WORDS } from '@/lib/titanium/i18n-brand';

// The static output of the image carries no vendor word (MP-05-24): the neutralizer
// that rewrites public/, the scan that gates public/ and .next/static, its allow-list,
// and the build config that swaps the admin pages out. The words are assembled here so
// this file is not a finding itself.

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

describe('neutralize-public: the words a visitor can read in public/', () => {
  it('turns the service worker fallback notification into neutral wording', () => {
    const source = `showNotification(state.focusNotificationTitle || "${UPSTREAM}", { body: state.focusNotificationBody || "The request was opened in ${UPSTREAM}. Click to bring it to the front." })`;
    const out = neutralize(source);
    expect(out).toContain('|| "Mail"');
    expect(out).toContain('"The request was opened in Mail. Click to bring it to the front."');
    expect(out).not.toMatch(VENDOR_RE);
  });

  it('takes the trailing "Mail" or "Webmail" with the name', () => {
    expect(neutralize(`rp: { name: "${UPSTREAM} Webmail" }, product: '${UPSTREAM} Mail'`)).toBe(`rp: { name: "Mail" }, product: 'Mail'`);
  });

  it('writes the server as "the mail server", capitalised at a sentence start', () => {
    expect(neutralize(`// ${SERVER} batches what changes`)).toBe('// The mail server batches what changes');
    expect(neutralize(`so ${SERVER} batches`)).toBe('so the mail server batches');
    expect(neutralize(`// a. ${SERVER} batches`)).toBe('// a. The mail server batches');
    expect(neutralize(`(${SERVER} before 1.0.3)`)).toBe('(The mail server before 1.0.3)');
    expect(neutralize(`only ${SERVER.toUpperCase()} knows`)).toBe('only the mail server knows');
  });

  it('keeps lowercase identifiers and everything else as it is', () => {
    const keep = `const key = "${UPSTREAM.toLowerCase()}-settings"; const x = ${UPSTREAM}Foo; const y = 1;`;
    expect(neutralize(keep)).toBe(keep);
  });

  it('rewrites the files that have a word, leaves the others and binary files alone', () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sw.js'), `// ${UPSTREAM} worker\n`);
    fs.writeFileSync(path.join(dir, 'sub', 'a.js'), 'const a = 1;\n');
    const binary = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(UPSTREAM)]);
    fs.writeFileSync(path.join(dir, 'icon.png'), binary);
    const changed = neutralizeTree(dir);
    expect(changed.map((file: string) => path.basename(file))).toEqual(['sw.js']);
    expect(fs.readFileSync(path.join(dir, 'sw.js'), 'utf8')).toBe('// Mail worker\n');
    expect(fs.readFileSync(path.join(dir, 'icon.png')).equals(binary)).toBe(true);
  });

  it('is run by the Dockerfile after the plugin sandbox is built, and the build context carries it', () => {
    const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf-8');
    const sandbox = dockerfile.indexOf('node scripts/build-plugin-sandbox.mjs');
    const neutralizer = dockerfile.indexOf('node scripts/titanium/neutralize-public.mjs public');
    expect(sandbox).toBeGreaterThan(-1);
    expect(neutralizer).toBeGreaterThan(sandbox);
    expect(neutralizer).toBeLessThan(dockerfile.indexOf('npx next build'));
    const ignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf-8');
    for (const file of ['brand-catalog-loader.cjs', 'neutralize-public.mjs']) expect(ignore).toContain(`!scripts/titanium/${file}`);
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

  it('fails a tree that has a word and passes it once the allow-list names the file, the word and why', () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'chunks'));
    fs.writeFileSync(path.join(dir, 'chunks', 'a.js'), `x("${UPSTREAM}")`);
    fs.writeFileSync(path.join(dir, 'chunks', 'b.js'), 'x("fine")');
    const none = parseAllowList('# nothing allowed\n');
    const bad = scanTree('.next/static', dir, none);
    expect(bad.files).toBe(2);
    expect(bad.findings).toHaveLength(1);
    expect(bad.findings[0]).toMatchObject({ file: '.next/static/chunks/a.js', word: UPSTREAM, count: 1 });

    const allow = parseAllowList(`.next/static/chunks/*.js | ${UPSTREAM} | an internal identifier no page shows\n`);
    const good = scanTree('.next/static', dir, allow);
    expect(good.findings).toEqual([]);
    expect(good.allowed).toBe(1);
    expect(allow[0].used).toBe(1);

    // A line for another word, or another path, does not cover it.
    const other = parseAllowList(`.next/static/chunks/*.js | ${SERVER} | why\npublic/** | ${UPSTREAM} | why\n`);
    expect(scanTree('.next/static', dir, other).findings).toHaveLength(1);
  });

  it('rejects an allow-list line without all three parts', () => {
    expect(() => parseAllowList(`public/sw.js | ${UPSTREAM}\n`)).toThrow(/line 1/);
    expect(() => parseAllowList(`public/sw.js | ${UPSTREAM} | \n`)).toThrow(/line 1/);
    expect(() => parseAllowList(`# c\npublic/sw.js | ${UPSTREAM} | a | b\n`)).toThrow(/line 2/);
  });

  it('has a committed allow-list that parses, and every entry says why', () => {
    const entries = parseAllowList(fs.readFileSync(path.join(ROOT, 'scripts/titanium/static-allowlist.txt'), 'utf-8'));
    for (const entry of entries) expect(entry.reason.length, entry.glob).toBeGreaterThan(10);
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
    expect(config).toMatch(/if \(!isLite\) \{[\s\S]*?NormalModuleReplacementPlugin\(/);
  });

  it('answers a page with the framework 404 and a layout with its children', async () => {
    const { default: DeniedPage } = await import('@/lib/titanium/denied-page');
    const { default: DeniedLayout } = await import('@/lib/titanium/denied-layout');
    expect(() => DeniedPage()).toThrow();
    expect(DeniedLayout({ children: 'child' })).toBe('child');
  });
});
