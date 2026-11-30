#!/usr/bin/env node
// Titanium Webmail (MP-05-24): neutral wording in the static files the image serves.
//
//   node scripts/titanium/neutralize-static.mjs <allow-list> <label>=<dir> [<label>=<dir> ...]
//
// A label may come twice (public=public and public=.next/standalone/public, the copy of
// public/ files that the standalone server output carries and the image copies over
// public/); a <dir> that does not exist is skipped.
//
// Runs inside the image build (Dockerfile), after `next build`, on public/ and
// .next/static (labels `public` and `.next/static`, the paths the allow-list
// sees). Every vendor word in a text file becomes a neutral word, except the
// ones scripts/titanium/static-allowlist.txt covers:
//
//   the upstream product name, with a trailing "Mail" or "Webmail"  ->  Mail
//   the mail server's name                                          ->  the mail server
//   the product name before an underscore (a logo file name)        ->  Mail_
//   the upstream site (docs, telemetry and relay hosts)             ->  webmail.invalid
//   the upstream repository address                                 ->  webmail.invalid/source
//
// Under public/ a file whose name carries a vendor word (the upstream logo art)
// is removed. The files in the repository stay untouched, so an upstream merge
// never conflicts. The smoke test then runs scripts/titanium/static-vendor-scan.mjs
// on the finished image and fails the build for any word left.
//
// Every distinct text that was rewritten is printed once with its count, so a
// build log shows exactly what changed (and a text that code compares with data
// from outside, which must stay as it is, is spotted and put on the allow-list).
//
// No dependencies. The vendor words are assembled at runtime so no tracked
// file of the fork spells them out.
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowedRanges, coveredBy, isBinary, parseAllowList, VENDOR_RE } from './static-vendor-scan.mjs';

const UPSTREAM = ['Bul', 'wark'].join('');
const SERVER = ['Stal', 'wart'].join('');
const LOWER = UPSTREAM.toLowerCase();

/** The neutral replacement of the upstream product name. */
export const NEUTRAL_PRODUCT = 'Mail';
/** The neutral replacement of the mail server's name. */
export const NEUTRAL_SERVER = 'the mail server';

// One pass, one alternative per kind; the first that matches at a position wins.
const NEUTRALIZE_RE = new RegExp(
  [
    // A built-in theme's description, kept readable.
    `(?<phrase>The ${LOWER}mail\\.org design system)`,
    // The product's full name ("<name> Mail", "<name> Webmail") is one word.
    `(?<product>\\b(?:${UPSTREAM}|${UPSTREAM.toUpperCase()})\\b(?:[ \\t]+(?:Webmail|Mail)\\b)?)`,
    `(?<server>\\b(?:${SERVER}|${SERVER.toUpperCase()})\\b)`,
    `(?<prefix>${UPSTREAM}_)`,
    `(?<repo>github\\.com/${LOWER}mail)`,
    `(?<site>${LOWER}mail\\.org)`,
  ].join('|'),
  'g',
);
const SENTENCE_START_RE = /(?:^|[.!?]\s+|["'“(*/]\s*)$/;

/**
 * `text` with every vendor word replaced, except the ones inside a range of
 * `skip` (see allowedRanges). `report(found, index)` is called for each replacement.
 */
export function neutralize(text, skip = [], report = () => {}) {
  return text.replace(NEUTRALIZE_RE, (...args) => {
    const found = args[0];
    const index = args[args.length - 3];
    const groups = args[args.length - 1];
    // The vendor word itself: the product name without the trailing "Mail" or "Webmail".
    const wordEnd = index + (groups.product ? UPSTREAM.length : found.length);
    if (coveredBy(skip, index, wordEnd)) return found;
    report(found, index);
    if (groups.phrase) return 'The default design system';
    if (groups.product) return NEUTRAL_PRODUCT;
    if (groups.prefix) return `${NEUTRAL_PRODUCT}_`;
    if (groups.repo) return 'webmail.invalid/source';
    if (groups.site) return 'webmail.invalid';
    const before = args[args.length - 2].slice(0, index);
    return SENTENCE_START_RE.test(before) ? NEUTRAL_SERVER.charAt(0).toUpperCase() + NEUTRAL_SERVER.slice(1) : NEUTRAL_SERVER;
  });
}

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
  }
}

/**
 * Rewrites the text files under `dir` that hold a vendor word the allow-list does
 * not cover, and, for the `public` label, removes the files whose name has one.
 * Returns { rewritten, removed, replaced }; `replaced` maps each replaced text, with 30 characters around it, to its count.
 */
export function neutralizeTree(label, dir, allow = []) {
  const rewritten = [];
  const removed = [];
  const replaced = new Map();
  for (const file of files(dir)) {
    const rel = `${label}/${path.relative(dir, file).split(path.sep).join('/')}`;
    const nameRanges = allowedRanges(rel, rel, allow);
    const nameHit = [...rel.matchAll(VENDOR_RE)].some((m) => !coveredBy(nameRanges, m.index, m.index + m[0].length));
    if (label === 'public' && nameHit) {
      rmSync(file);
      removed.push(rel);
      continue;
    }
    const bytes = readFileSync(file);
    if (isBinary(bytes)) continue;
    const before = bytes.toString('utf8');
    const after = neutralize(before, allowedRanges(before, rel, allow), (found, index) => {
      const context = before.slice(Math.max(0, index - 30), index + found.length + 30).replace(/\s+/g, ' ');
      replaced.set(context, (replaced.get(context) ?? 0) + 1);
    });
    if (after === before) continue;
    writeFileSync(file, after, { mode: statSync(file).mode });
    rewritten.push(rel);
  }
  return { rewritten, removed, replaced };
}

function main(argv) {
  const [allowFile, ...trees] = argv;
  if (!allowFile || trees.length === 0) {
    console.error('usage: neutralize-static.mjs <allow-list> <label>=<dir> [<label>=<dir> ...]');
    return 2;
  }
  const allow = parseAllowList(readFileSync(allowFile, 'utf8'));
  for (const spec of trees) {
    const at = spec.indexOf('=');
    const label = spec.slice(0, at);
    const dir = spec.slice(at + 1);
    // The standalone server output carries its own copy of the files its routes read from public/.
    if (!existsSync(dir)) {
      console.log(`neutralize-static ${label}: ${dir} does not exist, skipped`);
      continue;
    }
    const { rewritten, removed, replaced } = neutralizeTree(label, dir, allow);
    console.log(`neutralize-static ${label} (${dir}): ${rewritten.length} file(s) rewritten, ${removed.length} file(s) removed`);
    for (const file of removed) console.log(`  removed ${file}`);
    const contexts = [...replaced].sort((a, b) => b[1] - a[1]);
    for (const [context, count] of contexts.slice(0, 400)) console.log(`  replaced x${count}: ...${context}...`);
    if (contexts.length > 400) console.log(`  ... ${contexts.length - 400} more distinct text(s)`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
