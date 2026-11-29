# Titanium Webmail patch index

Titanium Webmail is a modified version of Bulwark Webmail (https://github.com/bulwarkmail/webmail),
forked at release 1.22.1 (commit c843a4a15c9ebcb433441e4de36558c423b13546), licensed AGPL-3.0 only.
Source: https://github.com/finedesignz/titanium-webmail. Every change to upstream files is listed
here so a rebase onto a newer upstream release is mechanical.

## Patch index

| Patch | Summary | Plan |
|-------|---------|------|
| base | Upstream CI workflows removed; guard workflow, workflow allow-list script, NOTICE and README fork sections, this file added. No upstream source file edited. | MP-05-04 |

| host | Host-driven config: every request host is resolved through the control plane; /api/config returns the request origin as JMAP URL, the OIDC issuer from env and the resolver's brand; SSO only. New code in lib/titanium/. | MP-05-07 |
| sso | Per-host SSO against our issuer: redirect_uri built from the validated host, no authorize override, discovery cached 5 min, nonce, host binding and id_token validation (RS256 via node:crypto, no new dependency). | MP-05-07 |

Later fork plans append one row each (MP-05-11, 15, 18).

## Patched upstream files

| File | Patch | Change |
|------|-------|--------|
| .github/workflows/*.yml (10 upstream files) | base | Deleted: they publish images, deploy or need secrets. Replaced by .github/workflows/guard.yml. |
| NOTICE | base | Titanium section prepended; upstream text unchanged below it. |
| README.md | base | "Titanium Webmail fork" section inserted before "Contents". |
| app/api/config/route.ts | host | Per-host answer: brand from lib/titanium/resolver.ts only (no admin/env branding chain), JMAP URL = https://<request host>, OAUTH_ISSUER_URL and OAUTH_CLIENT_ID from env, SSO only (oauthOnly, no fallback, no forgot-password or account-management entry), neutral 404 for a host that is not a resolvable webmail host. |
| lib/admin/domain-branding.ts | host | pickRequestHost reads the Host header only (lib/titanium/host.ts requestHost); X-Forwarded-Host only from TITANIUM_EDGE_ADDRS peers. The rest of the file is unchanged. |
| app/api/auth/sso/start/route.ts | sso | Host must resolve to a webmail host (else neutral 404); redirect_uri = https://<host>/auth/callback (the request's redirect_uri is ignored); authorize URL from the discovery document only (OAUTH_AUTHORIZE_URL and oauthAuthorizeUrl no longer read); scope = lib/titanium/oidc.ts TITANIUM_SCOPES; nonce added; pending cookie also stores nonce, host and always requires iss. |
| app/api/auth/sso/complete/route.ts | sso | Callback host must equal the host stored at start (checked before any token request); id_token verified (lib/titanium/oidc.ts verifyIdToken) before any cookie or token is stored. |
| Dockerfile | sso | ARG NEXT_PUBLIC_LOCALE_PREFIX default is never (was empty, which also meant never), so the callback path is exactly /auth/callback. |
| package.json | host | Script test:titanium (vitest on lib/titanium/__tests__). |
| .github/workflows/guard.yml | host | Step "Titanium tests" runs npm run test:titanium. |

Known consequence: lib/__tests__/standalone-guard.test.ts reads .github/workflows/standalone-release.yml
(line 256) and fails once the full vitest suite runs. The guard job runs only `npm run test:translations`.
The plan that adds the full suite must patch or drop that assertion and record it here.

## Env

Fork environment variables, names only (values are set in the deployment, never committed).

| Name | Used by | Meaning |
|------|---------|---------|
| TITANIUM_CONTROL_PLANE_URL | lib/titanium/resolver.ts, gate | Base URL of the control plane: resolver calls and the login-host redirect target. |
| WEBMAIL_BRAND_TOKEN | lib/titanium/resolver.ts | Bearer token for GET <control plane>/api/brand/resolve. |
| OAUTH_ISSUER_URL | lib/titanium/oidc.ts, /api/config | Issuer of the one OpenID provider (our control plane). |
| OAUTH_CLIENT_ID | lib/titanium/oidc.ts, /api/config | The public client id registered at that issuer. |
| TITANIUM_EDGE_ADDRS | lib/titanium/host.ts | Comma separated peer addresses whose X-Forwarded-Host is trusted. Unset: Host header only. |
| JMAP_SERVER_URL, SESSION_SECRET | upstream | Still required by the upstream token exchange and sealed cookies. |

Resolver contract (MP-05-06): GET <TITANIUM_CONTROL_PLANE_URL>/api/brand/resolve?host=<normalized host>
with Authorization Bearer; 200 {brand: {productName, supportEmail, legalFooter, accentDark, accentLight,
logoUrl}, host: {host, kind}}; 404 for every host that is not an enabled verified brand host. Timeout 3 s,
60 s in-memory cache per host. Any other outcome (error, timeout, malformed body, answer for another host)
fails closed: neutral 404, never a default brand.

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
