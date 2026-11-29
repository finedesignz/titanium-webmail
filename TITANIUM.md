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
| gate | Proxy gate: upstream admin, setup, impersonate and password sign-in routes answer a neutral 404 on every host; login-kind hosts are redirected to the control plane; unknown hosts, resolver outages and unknown kinds answer a neutral 404. Password sign-in is always disabled. | MP-05-07 |

| brand | Vendor branding removed from every rendered surface: message catalogs branded at request time (lib/titanium/i18n-brand.ts), layout, manifest, OG image, PWA icon and favicon read the resolver brand only, a Source link on every page at the running commit, an About page, no outgoing X-Mailer or User-Agent, Settings > Security removed, vendor guard in CI. | MP-05-11 |

Later fork plans append one row each (MP-05-15, 18).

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
| proxy.ts | gate | Three lines after the boot gate call titaniumGate (lib/titanium/gate.ts). Health and metrics probes stay before it and answer on any host. |
| lib/auth/password-sign-in.ts | gate | passwordSignInDisabled() returns true: every upstream route that turns a password or Basic credential into a session refuses it. |
| package.json | host | Script test:titanium (vitest on lib/titanium/__tests__). |
| .github/workflows/guard.yml | host | Step "Titanium tests" runs npm run test:titanium. |
| i18n/request.ts | brand | One call after the plain-language overlay: messages branded with the request's brand (brandRequestMessages). Locale files are untouched. |
| i18n/catalog.ts | brand | loadCatalog (server layouts) returns the branded catalog; the unbranded builder is renamed loadUnbrandedCatalog. |
| components/providers/intl-provider.tsx | brand | Catalogs the browser loads itself (language switch, rest of a first-screen catalog) are branded with the product name from the page's application-name meta tag. |
| lib/product-name.ts | brand | productName() returns the brand name or the neutral "Webmail"; it no longer falls back to the upstream product name. |
| app/(main)/layout.tsx | brand | Title, favicon, palette, theme colour and login backdrop come from the resolver brand only (no admin/env branding chain, no built-in favicon); renders the Source link in the body. |
| app/manifest.ts | brand | Name, short name, colours and icons from the resolver brand; no built-in icons or screenshots. |

### Message branding (MP-05-11)

Shipped locales (counted from the tree): 33

Locale files are never edited. At request time lib/titanium/i18n-brand.ts replaces the upstream product
name (also "<name> Mail" and "<name> Webmail") with the brand's productName and the mail server's name with
"the mail server" (English) or the productName (every other language). ICU placeholders and plural forms are
untouched; a productName with ICU syntax is quoted. A test runs every shipped locale (common.json and plain.json,
alone and over English) through it and fails if a vendor word survives.

Message keys removed from every locale (they name a vendor after replacement or describe an upstream-only edition):

- `settings.security.not_available` (links to the upstream docs site; Settings > Security is not offered)
- `settings.notifications.push.status_lite` (describes the upstream static edition)

### Routes denied on every host (gate)

Taken from the upstream 1.22.1 route tree; the list lives in `DENIED_PATH_PREFIXES` (lib/titanium/gate.ts),
matched on the decoded path, case-insensitively, with or without a locale segment in front:

- `/admin` and everything under it (admin dashboard pages: login, change-password, branding, ...)
- `/setup` and everything under it (setup wizard)
- `/api/admin/*` (admin API), `/api/setup/*` (setup API)
- `/api/auth/impersonate` and `/api/auth/impersonate/return`
- `/api/auth/verify` (the login form's credential pre-check) and `/api/auth/totp-token-exchange`
  (password + TOTP for tokens): the password sign-in route and the API the login form posts to.

Not covered by the gate (the proxy matcher skips them; each needs a session or its own token):
`/api/webdav`, `/api/plugin-proxy` and `/api/wopi/files/<id>/contents`. The edge deny list is MP-05-14.
Upstream settings pages for account security are hidden by MP-05-11.

### Upstream tests invalidated by the patches (not run by the guard)

The guard runs only `npm run test:translations` and `npm run test:titanium`. The patched behavior makes
some upstream tests fail when the full vitest suite runs; a plan that adds the full suite must update or
drop them. Expected, by file (from reading the patched code, not from a run):
lib/__tests__/config-route.test.ts, lib/__tests__/domain-branding.test.ts (X-Forwarded-Host in
pickRequestHost), lib/__tests__/sso-start-route.test.ts, lib/__tests__/sso-complete-route.test.ts,
lib/__tests__/pair-sso-start-reauth.test.ts, lib/__tests__/pair-reauth-sso-complete.test.ts,
lib/__tests__/proxy-*.test.ts (every request now needs a resolvable host), and tests of the password
sign-in routes. Plus the earlier lib/__tests__/standalone-guard.test.ts (below).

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
