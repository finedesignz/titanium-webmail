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

| setup | Device setup: server proxy /api/titanium/setup/* to the control plane's /api/webmail-setup/* (constant allow-list, bearer from the access-token cookie), the /device-setup page (mail settings, Apple profile, app passwords, test email) and a first-login banner. New code in lib/titanium/ and app/api/titanium/. App passwords only; nothing sets, resets or asks for a mailbox password. | MP-05-15 |

| image | Public image pipeline: image.yml builds the Dockerfile on a GitHub-hosted runner, scripts/titanium/smoke.sh runs the built image against stub resolver and issuer servers (health, denied routes, brand, source link, vendor words in the login HTML and the static output, egress log), and a push to main publishes ghcr.io/finedesignz/titanium-webmail, attests build provenance and signs it keyless. Dockerfile: runner stage carries GIT_COMMIT and SOURCE_CODE_URL (ARG and ENV), OCI source and revision labels, and the no-third-party-traffic switches. | MP-05-18 |

| static | Static output carries no vendor word: message catalogs are rewritten while they are bundled (tokens for the vendor words, branded at request time as before), the admin and setup pages are replaced by stubs in the build, the image build rewrites the vendor words left in public/ and .next/static to neutral words (except scripts/titanium/static-allowlist.txt) and removes the upstream logo art, and smoke.sh fails the build when a word is left. | MP-05-24 |

Later fork plans append one row each.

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
| .github/workflows/guard.yml | host, brand | Step "Titanium tests" runs npm run test:titanium; step "Vendor guard" runs scripts/titanium/vendor-guard.mjs (MP-05-11). |
| i18n/request.ts | brand | One call after the plain-language overlay: messages branded with the request's brand (brandRequestMessages). Locale files are untouched. |
| i18n/catalog.ts | brand | loadCatalog (server layouts) returns the branded catalog; the unbranded builder is renamed loadUnbrandedCatalog. |
| components/providers/intl-provider.tsx | brand | Catalogs the browser loads itself (language switch, rest of a first-screen catalog) are branded with the product name from the page's application-name meta tag. |
| lib/product-name.ts | brand | productName() returns the brand name or the neutral "Webmail"; it no longer falls back to the upstream product name. |
| app/(main)/layout.tsx | brand | Title, favicon, palette, theme colour and login backdrop come from the resolver brand only (no admin/env branding chain, no built-in favicon); renders the Source link in the body. |
| app/manifest.ts | brand | Name, short name, colours and icons from the resolver brand; no built-in icons or screenshots. |
| app/api/og-image/route.ts | brand | Card drawn from the resolver brand's logo (a path is fetched from the brand host); 404 without a logo or on a host that is not a webmail host. The built-in wordmark defaults are gone. |
| app/api/pwa-icon/[size]/route.ts | brand | Icon drawn from the resolver brand's logo; 404 without a logo or on a host that is not a webmail host. The built-in icon defaults are gone. |
| app/api/config/route.ts | brand | sourceCodeUrl is lib/titanium/source-link.tsx sourceCodeHref() (SOURCE_CODE_URL at GIT_COMMIT), never empty. |
| proxy.ts | brand | /about is not localized (isAboutRoute, like /open-link): the locale middleware skips it. |
| lib/titanium/gate.ts | brand | /settings/security added to DENIED_PATH_PREFIXES (neutral 404 on every host, with or without a locale). |
| components/settings/settings-app.tsx | brand | Settings > Security removed: no navigation entry, no render of the upstream page (account-security-settings.tsx stays in the tree, unreachable). |
| components/settings/about-data-settings.tsx | brand | About card: brand name and logo only (no built-in mark), always the exact-source link, never the upstream repository link. |
| components/settings/files-settings.tsx | brand | Sample thumbnail is the brand logo, no built-in logo. |
| components/settings/themes-settings.tsx | brand | Default theme author is the brand name. |
| components/settings/spam-siege-game.tsx | brand | Decoy sender "Mail Support" instead of one named after the upstream product. |
| components/email/email-viewer.tsx | brand | Demo-mode welcome card no longer draws the upstream logo (demo mode is forced off in this fork). |
| components/tour/tour-steps.ts | brand | Welcome-mail lookup matches "Welcome to" instead of the upstream product name. |
| components/ui/dialog-surface.tsx | brand | Pop-out window title falls back to the page title, not the upstream name. |
| lib/jmap/client.ts | brand | After the message headers are assembled, stripSoftwareHeaders (lib/titanium/mail-headers.ts) removes any X-Mailer or User-Agent property. The composer sets none itself. |
| proxy.ts | setup | /device-setup is not localized (isDeviceSetupRoute, like /about): the locale middleware skips it. |
| app/(main)/layout.tsx | setup | One line renders FirstLoginBanner (lib/titanium/first-login-banner.tsx) after the children; nothing when the visitor has no sign-in cookie. |
| Dockerfile | image | Builder and runner stages take ARG and ENV for GIT_COMMIT and SOURCE_CODE_URL (the runner had neither); runner labels: title, source, url and revision are the fork's, vendor label removed; ENV NO_THIRD_PARTY_TRAFFIC=true, BULWARK_UPDATE_CHECK=off, BULWARK_TELEMETRY=off. Base image digest unchanged (checked present in the registry). |
| .github/workflows/image.yml | image | New (allow-listed since MP-05-04): jobs build-and-smoke (pull request and push) and publish (push to main). |
| scripts/titanium/smoke.sh, scripts/titanium/egress-log.cjs | image | New: the image smoke test and the outbound-connection recorder it preloads with NODE_OPTIONS. |
| scripts/titanium/smoke.sh | static | The two "SMOKE record" lines are now checks: public/ and .next/static are copied out of the container and scanned (static-vendor-scan.mjs, allow-list static-allowlist.txt). |
| next.config.ts | static | Inside the existing webpack hook, not in a Lite build: a rule that runs scripts/titanium/brand-catalog-loader.cjs on locales/*/common.json and plain.json, and two NormalModuleReplacementPlugin entries that swap the page.tsx and layout.tsx files under app/(main)/admin and app/(main)/setup for lib/titanium/denied-page.tsx and denied-layout.tsx. |
| Dockerfile | static | One step in the builder RUN, after `next build`: scripts/titanium/neutralize-static.mjs on public, .next/standalone/public (the standalone output carries its own copy of the files its routes read, and the runner copies it over public/) and .next/static. |
| .dockerignore | static | The four scripts/titanium files the build needs are let into the build context. |
| next.config.ts, public/sw.js, app/api/bimi/route.ts, app/api/favicon/route.ts, app/api/plugin-proxy/route.ts, lib/plugin-sandbox/proxy-client.ts, lib/__tests__ (the tests that read those names) | static | Response header names without a vendor word: X-Powered-By removed, X-Bulwark-Build now X-Build, the sender-icon and plugin-proxy headers renamed (see "Response headers"). |
| lib/titanium/i18n-brand.ts | static | PRODUCT_TOKEN and SERVER_TOKEN: the tokens the loader writes are replaced by the brand like the vendor words; the vendor words themselves are decoded at run time (a minifier folds a joined literal back into a word in the browser bundle). |

### Device setup (MP-05-15)

New files: app/api/titanium/setup/[...path]/route.ts (proxy), app/(main)/device-setup/page.tsx,
lib/titanium/setup-api.ts (allow-list, contract parsers, browser calls), lib/titanium/device-setup.tsx
(panel and banner), lib/titanium/first-login-banner.tsx, lib/titanium/messages/en.json (panel strings; the
upstream catalogs are not touched, so the every-locale test does not see them). Tests: setup-proxy.test.ts,
device-setup.test.tsx.

Proxy: forwards only `info` (GET), `first-login` (GET, POST), `test-email` (GET, POST), `app-passwords` (GET,
POST), `app-passwords/<uuid>` (DELETE) and `mobileconfig-link` (POST) to
`<TITANIUM_CONTROL_PLANE_URL>/api/webmail-setup/<path>`; any other path or method is a neutral 404. The target is
built from the constant list; the id must match the UUID pattern. Bearer = the access token cached in the
httpOnly `jmap_at` cookie (slot 0; read with decodeCachedAccessToken), `X-Titanium-Host` = the validated request
host. POSTs must be same-origin (403 otherwise). The browser's Cookie and Authorization headers are never
forwarded. Request bodies are rebuilt (`{label}`, `{action: "dismiss"}`, none); an error answer keeps only its
`error` code. The panel renews the token through the upstream `PUT /api/auth/token?slot=0&force=true` after a 401.

### Message branding (MP-05-11)

Shipped locales (counted from the tree): 33

Locale files are never edited. Since MP-05-24 the catalogs that are bundled (server and browser) are not the
raw files: scripts/titanium/brand-catalog-loader.cjs writes `__TW_PRODUCT__` where the upstream product name
stood (with a trailing "Mail" or "Webmail") and `__TW_SERVER__` where the mail server's name stood, and drops the
two removed keys below, so .next/static has no vendor word. At request time lib/titanium/i18n-brand.ts replaces the
tokens (and, for a catalog that did not come through the loader, the vendor words) the same way as before: the upstream product
name (also "<name> Mail" and "<name> Webmail") with the brand's productName and the mail server's name with
"the mail server" (English) or the productName (every other language). ICU placeholders and plural forms are
untouched; a productName with ICU syntax is quoted. A test runs every shipped locale (common.json and plain.json,
alone and over English) through it and fails if a vendor word survives.

Message keys removed from every locale (they name a vendor after replacement or describe an upstream-only edition):

- `settings.security.not_available` (links to the upstream docs site; Settings > Security is not offered)
- `settings.notifications.push.status_lite` (describes the upstream static edition)

Known residuals (not rendered text, left as upstream): static files under public/ (upstream icons, screenshots,
branding art) stay in the tree but no page, manifest or route references them; storage keys, DOM events, CSS
class names, service-worker cache names and response header names that carry the upstream name; User-Agent
strings of outgoing server-side fetches (calendar import, translation, BIMI, image proxy); log lines and the
dev-only mock server. The vendor guard covers rendered sources (see Vendor guard below); a live check of sent
mail headers is MP-05-19.

### Vendor guard (MP-05-11)

`node scripts/titanium/vendor-guard.mjs` runs in guard.yml. It scans components, pages, the manifest and the
brand image routes for a vendor word in code or text (comments, imports and lowercase identifiers are ignored),
and fails with file:line. Allowed files: app/(main)/about/page.tsx, lib/titanium/i18n-brand.ts, and the
unreachable upstream Security page component. It also fails when the settings navigation lists a Security entry
again. Locale JSON is covered by the every-locale test in lib/titanium/__tests__/branding.test.ts.

### Routes denied on every host (gate)

Taken from the upstream 1.22.1 route tree; the list lives in `DENIED_PATH_PREFIXES` (lib/titanium/gate.ts),
matched on the decoded path, case-insensitively, with or without a locale segment in front:

- `/admin` and everything under it (admin dashboard pages: login, change-password, branding, ...)
- `/setup` and everything under it (setup wizard)
- `/api/admin/*` (admin API), `/api/setup/*` (setup API)
- `/api/auth/impersonate` and `/api/auth/impersonate/return`
- `/api/auth/verify` (the login form's credential pre-check) and `/api/auth/totp-token-exchange`
  (password + TOTP for tokens): the password sign-in route and the API the login form posts to.
- `/settings/security` (Settings > Security, MP-05-11)

Not covered by the gate (the proxy matcher skips them; each needs a session or its own token):
`/api/webdav`, `/api/plugin-proxy` and `/api/wopi/files/<id>/contents`. The edge deny list is MP-05-14.
Upstream account-security settings are hidden by MP-05-11 (`/settings/security` above).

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

### Static output without vendor words (MP-05-24)

BRAND-07: no file a visitor of a brand host can download names the upstream webmail or the mail server. Four
mechanisms, all build-time; no upstream source file is edited, only next.config.ts, the Dockerfile and .dockerignore get the hooks listed above:

1. Message catalogs: scripts/titanium/brand-catalog-loader.cjs (webpack rule in next.config.ts), see "Message
   branding". branding.test.ts runs every shipped locale through the loader and compares the result with branding
   the raw file.
2. Admin and setup pages: next.config.ts swaps their page.tsx and layout.tsx files for lib/titanium/denied-page.tsx
   (a framework 404) and denied-layout.tsx, so the admin client code never reaches .next/static. Both areas already
   answer 404 on every host (gate).
3. Everything else, in the image build: scripts/titanium/neutralize-static.mjs rewrites each vendor word in text files
   under public/ and .next/static: the product name (with "Mail" or "Webmail") becomes "Mail", the server's name becomes
   "the mail server", `<name>_` in a logo file name becomes `Mail_`, the upstream site becomes webmail.invalid and the
   repository address webmail.invalid/source; files under public/ whose name has a vendor word (the upstream logo art in
   public/branding) are removed. It prints every distinct rewritten text with 30 characters around it, so the build
   log shows what changed. This covers the service worker (comments, the fallback notification title and body), the
   plugin sandbox runtime, and upstream code strings in the chunks (phishing-report text, iCal and vCard PRODID, the
   document title fallback, theme descriptions, plugin messages, the push relay and telemetry host defaults).
4. The gate: smoke.sh copies public/ and .next/static out of the built image and runs scripts/titanium/static-vendor-scan.mjs
   (the same word list as the vendor guard plus `<name>_` and the upstream site and repository addresses; file names
   count). Any word that is neither rewritten nor on scripts/titanium/static-allowlist.txt fails the build at the "Smoke
   test" step and the log lists file, word and a sample.

Allow-list (scripts/titanium/static-allowlist.txt): one line per exception, `<path glob> | <text> | <reason>`; only the
vendor words inside an occurrence of <text> are kept. Today: the default calendar and address book names the mail
server gives an account (matched, never shown), the `X-<upstream>-` header names (policy scope and domains,
classification label, team notes, login grant, plugin proxy: names in server code and in stored messages), the
`(<server> SMTP)` Received-header pattern, and the Sieve script marker line. The source link, NOTICE and About
attribution (AGPL) are server rendered pages and are not in the static trees, so nothing is listed for them.

After an upstream sync: run nothing locally; the PR's build-and-smoke run is the proof. A new upstream string with a vendor
word is rewritten by step 3. If it is a name the code compares with outside data (look for the text in the "replaced"
lines of the build log: a regular expression, a header or property name, a stored marker), add an allow-list line for that
exact text; a new locale needs nothing (the loader covers every locales/<code>/common.json and plain.json).

Residuals, by design: (a) a brand without a logo gets a missing image where upstream showed its own logo (the default
`/branding/<name>_*` URLs now point at files that are not shipped); (b) the push relay and telemetry host defaults in
the chunks now name webmail.invalid (no default traffic to the upstream hosts; NO_THIRD_PARTY_TRAFFIC already keeps the
server from calling them); (c) lowercase identifiers (storage keys, CSS classes, keyword names) and `.next/standalone`
server code are not served as static files and are not scanned.

Response headers (MP-05-24 follow-up): no header the server sends names a vendor. `X-Powered-By` is gone (neither Next.js
nor headers() sends it); the build header is `X-Build` (public/sw.js reads `x-build`); the sender-icon routes answer
`X-Bimi` and `X-Favicon`; the plugin proxy answers `x-proxy-error` (lib/plugin-sandbox/proxy-client.ts reads it). The
upstream tests that read the old names are updated with them. smoke.sh fetches the login page, `/api/config` and one
static chunk from the built image and fails when any header name or value holds a vendor word in any case; there is no
allow-list for headers. The request headers the browser sends to the app's own API (`X-<upstream>-Method`, `-Capture`,
`-Policy-*`, `-Login-Grant`, `-Label`, `-Note-*`) are not response headers and stay (allow-list above).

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
| SOURCE_CODE_URL | lib/titanium/source-link.tsx | Base URL of the published source (https only, default https://github.com/finedesignz/titanium-webmail). Link = SOURCE_CODE_URL/tree/GIT_COMMIT on every page, /about and /api/config. |
| GIT_COMMIT | lib/titanium/source-link.tsx | Commit hash of the running build (7 to 40 hex). The Dockerfile already exports it as ENV; unset or not a hash gives the link to SOURCE_CODE_URL alone. Set by image.yml (MP-05-18) as a build arg. |
| NO_THIRD_PARTY_TRAFFIC | image (Dockerfile ENV) | `true`: the server makes no third-party calls (version check, telemetry, BIMI and similar). |
| BULWARK_UPDATE_CHECK, BULWARK_TELEMETRY | image (Dockerfile ENV) | `off`: the two schedulers that also read their own switch. |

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
- Workflow allow-list: guard.yml and image.yml (scripts/titanium/check-workflows.mjs). Every `uses:` must be
  pinned to a 40-hex SHA.
- image.yml actions: docker/setup-buildx-action f87e5991a6d7451dcb8d9637bfbc97413f497069 (v4.4.1),
  docker/build-push-action c3c9e263c25d99ce0380d002d59b67737d91b0dc (v7.4.0),
  docker/login-action 8aa5831fb8d48d8f76594c7ddde61ae58019f550 (v4.8.0),
  actions/upload-artifact cf430e030ddbb5b0abf93d22962f4752f3646cd9 (v7.0.2),
  actions/download-artifact 9000827ccba6bdab643e8b6fd33ac0654aef8333 (v8.0.2),
  actions/attest 1e69f48acb82d1966a394da916b4c1698aa569d6 (v4.2.2),
  sigstore/cosign-installer 881c63bd87e38389154debd8331404ce7ca8a3ab (v4.1.4).
- Base image: node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 (builder and runner).
- Image: ghcr.io/finedesignz/titanium-webmail, tags `<upstream version>-tw.<run number>` and `sha-<12 hex>`, one digest.
  First publish (main commit 6c57023772e84b4deafc6e6d1477fbb2f51e7bc5, run
  https://github.com/finedesignz/titanium-webmail/actions/runs/46329783336): digest
  sha256:8033f7431821b769438a59ec7ad0381f29668fa0725a5a51cb8ab0258c9de9fb, tags 1.22.1-tw.<run number> and
  sha-6c57023772e8; package public, signed (cosign keyless), build provenance attested. Every push to main
  publishes again, so the current digest is the TW_DIGEST line of the latest image.yml run on main.
- Branch protection on main (since MP-05-18): required checks `guard` and `build-and-smoke` (GitHub Actions app),
  strict, admins included, no force push, no deletion.
- main commit after the base merge: recorded by the next fork PR.
