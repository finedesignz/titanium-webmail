#!/usr/bin/env node
// Fails (exit 1) when a vendor word is spelled out in a source that is rendered
// to users, outside the allow-list, and when the settings navigation lists the
// upstream Security entry again.
//
//   node scripts/titanium/vendor-guard.mjs [repo root]    default: the current directory
//
// Scope: tracked .ts/.tsx files under components/, app/(main)/ (without the
// admin and setup pages, which the proxy gate denies on every host), app/*.ts
// (the manifest), the brand image and config routes, and lib/titanium/, plus
// .html and .webmanifest files under public/. Comments, import lines and
// identifiers (a vendor word glued to other letters, or in lowercase inside a
// storage key or event name) are not rendered text and are ignored. Message
// catalogs are not scanned here: they are branded at request time and the
// every-locale test in lib/titanium/__tests__/branding.test.ts covers them.
//
// No dependencies, so it runs before any install result matters. The vendor
// words are assembled at runtime so this file does not trip itself.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM = ['Bul', 'wark'].join('');
const SERVER = ['Stal', 'wart'].join('');

// A vendor name as a whole word (any of the usual cases), a logo file name that
// starts with it, or a link to the upstream docs site or repository.
export const RENDERED_WORD = new RegExp(
  [
    `\\b(?:${UPSTREAM}|${SERVER}|${UPSTREAM.toUpperCase()}|${SERVER.toUpperCase()})\\b`,
    `${UPSTREAM}_`,
    `${UPSTREAM.toLowerCase()}mail\\.org`,
    `github\\.com/${UPSTREAM.toLowerCase()}mail`,
  ].join('|'),
);

// Files that may spell a vendor word out, and why.
export const ALLOWED_FILES = new Map([
  ['app/(main)/about/page.tsx', 'the About page names the upstream project (AGPL attribution)'],
  ['lib/titanium/i18n-brand.ts', 'the message branding names the words it replaces'],
  ['components/settings/account-security-settings.tsx', 'upstream Security page: not rendered, route denied and navigation entry removed'],
]);

const SCOPE_DIRS = [/^components\//, /^app\/\(main\)\//, /^lib\/titanium\//];
const SCOPE_FILES = [/^app\/[^/]+\.tsx?$/, /^app\/api\/(?:og-image|pwa-icon|config)\//];
const EXCLUDED = [
  /(?:^|\/)__tests__\//,
  /\.(?:test|spec|stories)\.[tj]sx?$/,
  /^app\/\(main\)\/(?:admin|setup)\//,
  /^components\/admin\//,
];
const PUBLIC_TEMPLATE = /^public\/.+\.(?:html|webmanifest)$/;

/** Whether the repo-relative `file` (forward slashes) is a rendered source this guard reads. */
export function inScope(file) {
  if (PUBLIC_TEMPLATE.test(file)) return true;
  if (!/\.tsx?$/.test(file)) return false;
  if (EXCLUDED.some((re) => re.test(file))) return false;
  return SCOPE_DIRS.some((re) => re.test(file)) || SCOPE_FILES.some((re) => re.test(file));
}

/** [{line, text}] for each line of `text` that spells a vendor word in code or text (not in a comment or import). */
export function scanText(text) {
  const blanked = text.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ''));
  const hits = [];
  blanked.split('\n').forEach((raw, index) => {
    const code = raw.replace(/(^|\s)\/\/.*$/, '$1');
    if (/^\s*(?:import\s|\}\s*from\s|export\s.*\sfrom\s)/.test(code)) return;
    if (RENDERED_WORD.test(code)) hits.push({ line: index + 1, text: code.trim().slice(0, 140) });
  });
  return hits;
}

const SETTINGS_NAV = 'components/settings/settings-app.tsx';

/** Findings when the settings navigation brings the upstream Security entry or page back. */
export function settingsNavFindings(text) {
  const findings = [];
  text.split('\n').forEach((raw, index) => {
    if (/^\s*\/\//.test(raw)) return;
    if (/id:\s*'security'/.test(raw)) {
      findings.push(`${SETTINGS_NAV}:${index + 1}: the upstream Security entry is back in the settings navigation (Settings > Security must not be offered)`);
    } else if (/\bAccountSecuritySettings\b/.test(raw)) {
      findings.push(`${SETTINGS_NAV}:${index + 1}: the upstream Security page is rendered again (Settings > Security must not be offered)`);
    }
  });
  return findings;
}

/** All findings for the repo at `root`, as printable strings. */
export function run(root) {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
  const findings = [];
  let scanned = 0;
  for (const file of tracked) {
    if (!inScope(file) || ALLOWED_FILES.has(file)) continue;
    const full = path.join(root, file);
    if (!existsSync(full)) continue;
    scanned += 1;
    for (const hit of scanText(readFileSync(full, 'utf8'))) {
      findings.push(`${file}:${hit.line}: vendor word in a rendered source: ${hit.text}`);
    }
  }
  const nav = path.join(root, SETTINGS_NAV);
  if (existsSync(nav)) findings.push(...settingsNavFindings(readFileSync(nav, 'utf8')));
  else findings.push(`${SETTINGS_NAV}: missing (the guard cannot check the settings navigation)`);
  return { findings, scanned };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? '.');
  const { findings, scanned } = run(root);
  if (findings.length > 0) {
    console.error(`vendor-guard: ${findings.length} finding(s) in ${scanned} scanned file(s):`);
    for (const finding of findings) console.error(`  ${finding}`);
    process.exit(1);
  }
  console.log(`vendor-guard: ok (${scanned} rendered source files scanned, settings navigation has no Security entry)`);
}
