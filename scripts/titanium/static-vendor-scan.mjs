#!/usr/bin/env node
// Titanium Webmail (MP-05-24): the static-output vendor-word gate.
//
//   node scripts/titanium/static-vendor-scan.mjs <allow-list> <label>=<dir> [<label>=<dir> ...]
//
// smoke.sh copies public/ and .next/static out of the built image and runs this
// on them (labels `public` and `.next/static`). Every text file below a <dir>,
// and every file name, is searched for a vendor word, as these are the files a
// visitor of a brand host can download. Exit 1 when one holds a word that the
// allow-list does not cover. The build has already rewritten the words it can
// (scripts/titanium/neutralize-static.mjs); what is left here is a failure or a
// listed exception.
//
// What counts: the upstream product name or the mail server's name as a whole
// word (capitalised or all capitals), the product name followed by an
// underscore, and the upstream project's site or repository address. Lowercase
// identifiers (storage keys, CSS classes) are not words a person reads and stay
// out, as in vendor-guard.mjs.
//
// Allow-list (scripts/titanium/static-allowlist.txt): one line per exception,
//   <path glob> | <text> | <why no end user can see it>
// The path is relative to /app (`public/sw.js`, `.next/static/chunks/x.js`); `*`
// stands for any characters except `/`, `**` for any characters. <text> is a
// literal piece of the file that holds a vendor word; only the vendor words
// inside an occurrence of that text are allowed, so a line never excuses a word
// elsewhere in the file. Blank lines and lines starting with # are comments. A
// line without all three parts, or whose text has no vendor word, fails the scan.
//
// No dependencies. The vendor words are assembled at runtime so this file does
// not trip a scan of the tree.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM = ['Bul', 'wark'].join('');
const SERVER = ['Stal', 'wart'].join('');

const PATTERNS = [
  `\\b(?:${UPSTREAM}|${SERVER}|${UPSTREAM.toUpperCase()}|${SERVER.toUpperCase()})\\b`,
  `${UPSTREAM}_`,
  `${UPSTREAM.toLowerCase()}mail\\.org`,
  `github\\.com/${UPSTREAM.toLowerCase()}mail`,
];

/** Everything the scan reports. */
export const VENDOR_RE = new RegExp(PATTERNS.join('|'), 'g');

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

/** Parses the allow-list text; throws with the line number on a line that is not valid. */
export function parseAllowList(text) {
  const entries = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const parts = line.split('|').map((part) => part.trim());
    if (parts.length !== 3 || parts.some((part) => !part)) {
      throw new Error(`allow-list line ${index + 1}: expected "<path glob> | <text> | <reason>", got: ${line}`);
    }
    if (!new RegExp(VENDOR_RE.source).test(parts[1])) {
      throw new Error(`allow-list line ${index + 1}: the text must contain a vendor word, got: ${parts[1]}`);
    }
    entries.push({ glob: parts[0], text: parts[1], reason: parts[2], re: globToRegExp(parts[0]), used: 0 });
  });
  return entries;
}

/**
 * The [start, end) ranges of `text` that the allow-list covers for the file
 * `rel`: every occurrence of an entry's text, for an entry whose glob matches.
 */
export function allowedRanges(text, rel, allow) {
  const ranges = [];
  for (const entry of allow) {
    if (!entry.re.test(rel)) continue;
    for (let at = text.indexOf(entry.text); at !== -1; at = text.indexOf(entry.text, at + 1)) {
      ranges.push({ start: at, end: at + entry.text.length, entry });
    }
  }
  return ranges;
}

/** The covering range of [start, end), or undefined. */
export function coveredBy(ranges, start, end) {
  return ranges.find((range) => start >= range.start && end <= range.end);
}

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
  }
}

/** Binary files (images, fonts, wasm) are not text; the scan skips their content. */
export function isBinary(bytes) {
  return bytes.subarray(0, 8000).includes(0);
}

/**
 * Scans one tree. `label` is the path prefix the allow-list sees. Returns
 * { files, findings, allowed }: findings are the matches outside the allow-list,
 * as { file, word, count, sample }; `allowed` counts the files with a covered word.
 */
export function scanTree(label, dir, allow) {
  const findings = [];
  let total = 0;
  let allowed = 0;
  for (const file of files(dir)) {
    const bytes = readFileSync(file);
    total++;
    const rel = `${label}/${path.relative(dir, file).split(path.sep).join('/')}`;
    // The file name is public too; the content only when it is text.
    const subjects = [{ text: rel, name: true }];
    if (!isBinary(bytes)) subjects.push({ text: bytes.toString('utf8'), name: false });
    const perWord = new Map();
    let fileAllowed = false;
    for (const subject of subjects) {
      const ranges = allowedRanges(subject.text, rel, allow);
      for (const match of subject.text.matchAll(VENDOR_RE)) {
        const covering = coveredBy(ranges, match.index, match.index + match[0].length);
        if (covering) {
          covering.entry.used++;
          fileAllowed = true;
          continue;
        }
        const seen = perWord.get(match[0]) ?? { count: 0, sample: '' };
        seen.count++;
        if (!seen.sample) {
          seen.sample = subject.name
            ? '(file name)'
            : subject.text.slice(Math.max(0, match.index - 40), match.index + match[0].length + 40).replace(/\s+/g, ' ');
        }
        perWord.set(match[0], seen);
      }
    }
    for (const [word, { count, sample }] of perWord) findings.push({ file: rel, word, count, sample });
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
  for (const entry of allow) console.log(`STATIC-VENDOR-SCAN allow-list ${entry.glob} | ${entry.text}: covered ${entry.used} occurrence(s)`);
  return flagged === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
