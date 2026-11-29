# Titanium Webmail patch index

Titanium Webmail is a modified version of Bulwark Webmail (https://github.com/bulwarkmail/webmail),
forked at release 1.22.1 (commit c843a4a15c9ebcb433441e4de36558c423b13546), licensed AGPL-3.0 only.
Source: https://github.com/finedesignz/titanium-webmail. Every change to upstream files is listed
here so a rebase onto a newer upstream release is mechanical.

## Patch index

| Patch | Summary | Plan |
|-------|---------|------|
| base | Upstream CI workflows removed; guard workflow, workflow allow-list script, NOTICE and README fork sections, this file added. No upstream source file edited. | MP-05-04 |

Later fork plans append one row each (MP-05-07, 11, 15, 18).

## Patched upstream files

| File | Patch | Change |
|------|-------|--------|
| .github/workflows/*.yml (10 upstream files) | base | Deleted: they publish images, deploy or need secrets. Replaced by .github/workflows/guard.yml. |
| NOTICE | base | Titanium section prepended; upstream text unchanged below it. |
| README.md | base | "Titanium Webmail fork" section inserted before "Contents". |

Known consequence: lib/__tests__/standalone-guard.test.ts reads .github/workflows/standalone-release.yml
(line 256) and fails once the full vitest suite runs. The guard job runs only `npm run test:translations`.
The plan that adds the full suite must patch or drop that assertion and record it here.

## Env

Fork environment variables are added here by the plans that introduce them (none yet).

## Pins

- Upstream: bulwarkmail/webmail tag 1.22.1, commit c843a4a15c9ebcb433441e4de36558c423b13546.
- Node: 22 (as in the upstream CI; the repo has no .nvmrc or engines field).
- actions/checkout 3d3c42e5aac5ba805825da76410c181273ba90b1 (v7.0.1).
- actions/setup-node 949feb2413d6458794dcd2491c4babbbce0c15c1 (v7.1.0).
- Workflow allow-list: guard.yml, and image.yml once MP-05-18 adds it
  (scripts/titanium/check-workflows.mjs). Every `uses:` must be pinned to a 40-hex SHA.
- Branch protection on main: required check `guard` (GitHub Actions app), strict, admins included,
  no force push, no deletion.
- main commit after the base merge: recorded by the next fork PR.
