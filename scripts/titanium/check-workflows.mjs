#!/usr/bin/env node
// Fails (exit 1) when .github/workflows holds a file outside the allow-list, or when any
// `uses:` reference is not pinned to a full 40-hex commit SHA. Local (./) and docker://
// references are refused too: they cannot be pinned by SHA.
//
//   node scripts/titanium/check-workflows.mjs [repo root]    default: the current directory
//
// No dependencies, so it runs before any install result matters.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const ALLOWED = new Set(['guard.yml', 'image.yml']);
const SHA_REF = /^[^\s@]+@[0-9a-f]{40}$/;
const USES_LINE = /^\s*(?:-\s+)?uses\s*:\s*(.*)$/;

const root = path.resolve(process.argv[2] ?? '.');
const dir = path.join(root, '.github', 'workflows');
const findings = [];

if (!existsSync(dir)) {
  findings.push('.github/workflows is missing (guard.yml must exist)');
} else {
  const names = readdirSync(dir, { withFileTypes: true });
  for (const entry of names) {
    if (!entry.isFile() || !ALLOWED.has(entry.name)) {
      findings.push(`${entry.name}: not in the workflow allow-list (${[...ALLOWED].join(', ')})`);
    }
  }
  if (!names.some((e) => e.name === 'guard.yml')) findings.push('guard.yml is missing');

  for (const entry of names) {
    if (!entry.isFile() || !ALLOWED.has(entry.name)) continue;
    const lines = readFileSync(path.join(dir, entry.name), 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      const m = USES_LINE.exec(line);
      if (!m) return;
      const ref = m[1].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
      if (!SHA_REF.test(ref)) {
        findings.push(`${entry.name}:${i + 1}: uses "${ref}" is not pinned to a 40-hex commit SHA`);
      }
    });
  }
}

if (findings.length > 0) {
  for (const f of findings) console.error(`FAIL ${f}`);
  process.exit(1);
}
console.log('check-workflows: ok');
