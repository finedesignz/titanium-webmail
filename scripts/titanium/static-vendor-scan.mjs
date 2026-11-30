#!/usr/bin/env node
// Titanium Webmail (MP-05-24): the static-output vendor-word gate.
//
//   node scripts/titanium/static-vendor-scan.mjs <allow-list> <label>=<dir> [<label>=<dir> ...]
//
// smoke.sh copies public/ and .next/static out of the built image and runs this
// on them (labels `public` and `.next/static`). Every text file below a <dir> is
// searched for a vendor word, as the files a visitor of a brand host can
// download. Exit 1 when a file holds one that the allow-list does not cover.
//
// What counts: the upstream product name or the mail server's name as a whole
// word (capitalised or all capitals), the product name followed by an
// underscore, and the upstream project's site or repository address. Lowercase
// identifiers (storage keys, header names, CSS classes) are not words a person
// reads and stay out, as in vendor-guard.mjs.
//
// Allow-list (scripts/titanium/static-allowlist.txt): one line per exception,
//   <path glob> | <matched text> | <why no end user can see it>
// The path is relative to /app (`public/sw.js`, `.next/static/chunks/x.js`); `*`
// stands for any characters except `/`, `**` for any characters. The matched
// text is exactly what the scan reports (for instance the word itself). Blank
// lines and lines starting with # are comments. A line that does not have all
// three parts fails the scan.
//
// No dependencies. The vendor words are assembled at runtime so this file does
// not trip a scan of the tree.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM = ['Bul', 'wark'].join('');
const SERVER = ['Stal', 'wart'].join('');

/** Everything the scan reports; the match text is the allow-list's second column. */
export const VENDOR_RE = new RegExp(
  [
    `\\b(?:${UPSTREAM}|${SERVER}|${UPSTREAM.toUpperCase()}|${SERVER.toUpperCase()})\\b`,
    `${UPSTREAM}_`,
    `${UPSTREAM.toLowerCase()}mail\\.org`,
    `github\\.com/${UPSTREAM.toLowerCase()}mail`,
  ].join('|'),
  'g',
);

function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      out += '.*';
      i++;
    } else if (ch === '*') {
      out += '[^/]*';
    } else {
      out += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

/** Parses the allow-list text; throws with the line number on a line that lacks a part. */
export function parseAllowList(text) {
  const entries = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const parts = line.split('|').map((part) => part.trim());
    if (parts.length < 3 || parts.slice(0, 3).some((part) => !part) || parts.length > 3) {
      throw new Error(`allow-list line ${index + 1}: expected "<path glob> | <matched text> | <reason>", got: ${line}`);
    }
    entries.push({ glob: parts[0], word: parts[1], reason: parts[2], re: globToRegExp(parts[0]), used: 0 });
  });
  return entries;
}

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
  }
}

/**
 * Scans one tree. `label` is the path prefix the allow-list sees. Returns
 * { files, findings, allowed }: findings are the matches outside the allow-list,
 * as { file, word, count, sample }.
 */
export function scanTree(label, dir, allow) {
  const findings = [];
  let total = 0;
  let allowed = 0;
  for (const file of files(dir)) {
    const bytes = readFileSync(file);
    total++;
    if (bytes.subarray(0, 8000).includes(0)) continue;
    const text = bytes.toString('utf8');
    const rel = `${label}/${path.relative(dir, file).split(path.sep).join('/')}`;
    const perWord = new Map();
    for (const match of text.matchAll(VENDOR_RE)) {
      const entry = perWord.get(match[0]) ?? { count: 0, sample: '' };
      entry.count++;
      if (!entry.sample) entry.sample = text.slice(Math.max(0, match.index - 40), match.index + match[0].length + 40).replace(/\s+/g, ' ');
      perWord.set(match[0], entry);
    }
    let fileAllowed = false;
    for (const [word, { count, sample }] of perWord) {
      const rule = allow.find((entry) => entry.word === word && entry.re.test(rel));
      if (rule) {
        rule.used++;
        fileAllowed = true;
      } else {
        findings.push({ file: rel, word, count, sample });
      }
    }
    if (fileAllowed) allowed++;
  }
  return { files: total, findings, allowed };
}

function main(argv) {
  const [allowFile, ...trees] = argv;
  if (!allowFile || trees.length === 0) {
    console.error('usage: static-vendor-scan.mjs <allow-list> <label>=<dir> [<label>=<dir> ...]');
    return 2;
  }
  let allow;
  try {
    allow = parseAllowList(readFileSync(allowFile, 'utf8'));
  } catch (error) {
    console.error(`static-vendor-scan: ${error.message}`);
    return 2;
  }
  let flagged = 0;
  for (const spec of trees) {
    const at = spec.indexOf('=');
    const label = spec.slice(0, at);
    const dir = spec.slice(at + 1);
    const { files: total, findings, allowed } = scanTree(label, dir, allow);
    const flaggedFiles = new Set(findings.map((finding) => finding.file)).size;
    flagged += flaggedFiles;
    console.log(`STATIC-VENDOR-SCAN ${label}: ${flaggedFiles} of ${total} files carry a vendor word outside the allow-list (${allowed} file(s) allowed)`);
    for (const finding of findings.slice(0, 40)) {
      console.log(`  ${finding.file}: ${finding.word} x${finding.count}  ...${finding.sample}...`);
    }
    if (findings.length > 40) console.log(`  ... ${findings.length - 40} more finding(s)`);
  }
  for (const entry of allow) console.log(`STATIC-VENDOR-SCAN allow-list ${entry.glob} | ${entry.word}: used ${entry.used}x`);
  return flagged === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
