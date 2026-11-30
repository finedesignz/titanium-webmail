#!/usr/bin/env node
// Titanium Webmail (MP-05-24): neutral wording in the static files the image serves from public/.
//
//   node scripts/titanium/neutralize-public.mjs [dir ...]     default: public
//
// Runs inside the image build, after the plugin sandbox is built and before the
// image takes public/ (Dockerfile). Every vendor word in a text file becomes a
// neutral word: the upstream product name (with a trailing "Mail" or "Webmail")
// becomes "Mail", the mail server's name becomes "the mail server" ("The mail
// server" after a sentence end or an opening bracket). That covers the service
// worker's comments and its fallback notification title and body, and the two
// strings in the plugin sandbox runtime. The files in the repository stay
// untouched, so an upstream merge never conflicts; the smoke test's static
// scan (scripts/titanium/static-vendor-scan.mjs) fails the build when a word is
// left anywhere under public/ or .next/static.
//
// No dependencies. The vendor words are assembled at runtime so no tracked
// file of the fork spells them out.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM = ['Bul', 'wark'].join('');
const SERVER = ['Stal', 'wart'].join('');

// A whole word, in the spellings the scan looks for (the name, and all capitals).
const UPSTREAM_RE = new RegExp(`\\b(?:${UPSTREAM}|${UPSTREAM.toUpperCase()})\\b(?:[ \\t]+(?:Webmail|Mail)\\b)?`, 'g');
const SERVER_RE = new RegExp(`\\b(?:${SERVER}|${SERVER.toUpperCase()})\\b`, 'g');
const SENTENCE_START_RE = /(?:^|[.!?]\s+|["'“(*/]\s*)$/;

/** The neutral replacement of the upstream product name. */
export const NEUTRAL_PRODUCT = 'Mail';
/** The neutral replacement of the mail server's name. */
export const NEUTRAL_SERVER = 'the mail server';

/** `text` with every vendor word replaced; the same text when there is none. */
export function neutralize(text) {
  return text.replace(UPSTREAM_RE, () => NEUTRAL_PRODUCT).replace(SERVER_RE, (_match, offset, whole) => {
    return SENTENCE_START_RE.test(whole.slice(0, offset))
      ? NEUTRAL_SERVER.charAt(0).toUpperCase() + NEUTRAL_SERVER.slice(1)
      : NEUTRAL_SERVER;
  });
}

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
  }
}

/** Rewrites every text file under `dir` that holds a vendor word; returns the paths changed. */
export function neutralizeTree(dir) {
  const changed = [];
  for (const file of files(dir)) {
    const bytes = readFileSync(file);
    // Binary files (images, fonts, wasm) are not text; the scan skips them as well.
    if (bytes.subarray(0, 8000).includes(0)) continue;
    const before = bytes.toString('utf8');
    const after = neutralize(before);
    if (after === before) continue;
    writeFileSync(file, after, { mode: statSync(file).mode });
    changed.push(file);
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2);
  for (const dir of dirs.length ? dirs : ['public']) {
    const changed = neutralizeTree(dir);
    console.log(`neutralize-public: ${changed.length} file(s) rewritten under ${dir}`);
    for (const file of changed) console.log(`  ${file}`);
  }
}
