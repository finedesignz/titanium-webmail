#!/usr/bin/env bash
# Loopback smoke test for the Titanium Webmail image (MP-05-18).
#
#   scripts/titanium/smoke.sh <image-ref-or-id> <git-commit-sha>
#
# Needs docker, curl, jq and node on the runner (all on ubuntu-latest). Runs on
# GitHub Actions only (image.yml); nothing here is meant to run on a developer PC.
#
# The image starts with --network host next to two one-file node stubs on
# loopback: a control-plane resolver (host mail.smoke.test is a webmail host,
# every other host is a 404) and an OIDC issuer (discovery and an empty JWKS).
# egress-log.cjs is preloaded into the app with NODE_OPTIONS and records every
# socket and DNS lookup the app makes.
#
# Every check runs even after one fails, so a single CI run shows all findings.
# Checks: health 200; admin, setup and password routes 404; an unknown host
# 404; the login page renders the stub brand and the exact-source link at the
# commit; SSO start reaches the stub issuer; no vendor word in the login HTML, in
# public/ or in .next/static (except what scripts/titanium/static-allowlist.txt
# lists); no vendor word in the response headers of the login page, an API answer and a
# static chunk (no allow-list); no outbound target other than the stubs and the app itself.
# Exit 0 only when every check passed.
set -uo pipefail

IMAGE="${1:?usage: smoke.sh <image> <git-commit-sha>}"
COMMIT="${2:?usage: smoke.sh <image> <git-commit-sha>}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="tw-smoke-$$"
APP_PORT=3000
RES_PORT=18081
ISS_PORT=18082
HOST_OK="mail.smoke.test"
HOST_BAD="unknown.smoke.test"
SOURCE_URL="https://github.com/finedesignz/titanium-webmail"
WORK="$(mktemp -d)"
mkdir -p "$WORK/egress"
chmod 777 "$WORK/egress"
FAILS=0
STUB_PID=""
CURL_RESOLVE=(--resolve "${HOST_OK}:${APP_PORT}:127.0.0.1" --resolve "${HOST_BAD}:${APP_PORT}:127.0.0.1")

# Random per run, masked in the Actions log.
SESSION_SECRET_VALUE="$(openssl rand -hex 32)"
echo "::add-mask::${SESSION_SECRET_VALUE}"

check() { # name, 1 (ok) or 0 (failed), detail
  if [ "$2" = 1 ]; then
    echo "SMOKE ok   $1: $3"
  else
    echo "SMOKE FAIL $1: $3"
    FAILS=$((FAILS + 1))
  fi
}

cleanup() {
  if [ "$FAILS" -ne 0 ]; then
    echo "--- container logs (last 150 lines) ---"
    docker logs --tail 150 "$NAME" 2>&1 || true
    echo "--- stub log ---"
    cat "$WORK/stubs.log" 2>/dev/null || true
  fi
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  if [ -n "$STUB_PID" ]; then kill "$STUB_PID" 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

http_code() { # curl args; prints the status, 000 when the request failed
  local c
  c="$(curl -sS --max-time 30 -o "$WORK/body" -w '%{http_code}' "${CURL_RESOLVE[@]}" "$@" 2>/dev/null)" || c=000
  printf '%s' "$c"
}

# ---- the two stubs (one node file) ----
cat >"$WORK/stubs.cjs" <<'STUBS'
'use strict';
const http = require('node:http');
const [resPort, issPort] = process.argv.slice(2).map(Number);
const send = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://stub');
    const host = url.searchParams.get('host');
    console.log(`resolver ${req.method} ${url.pathname} host=${host}`);
    if (url.pathname !== '/api/brand/resolve' || req.headers.authorization !== 'Bearer smoke-brand-token') {
      return send(res, 404, { error: 'not_found' });
    }
    if (host !== 'mail.smoke.test') return send(res, 404, { error: 'not_found' });
    return send(res, 200, {
      brand: {
        productName: 'Smoke Mail',
        supportEmail: 'help@smoke.test',
        legalFooter: '',
        accentDark: '#112233',
        accentLight: '#445566',
        logoUrl: '',
      },
      host: { host: 'mail.smoke.test', kind: 'webmail' },
    });
  })
  .listen(resPort, '127.0.0.1', () => console.log('resolver ready'));

const issuer = `http://127.0.0.1:${issPort}`;
http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://stub');
    console.log(`issuer ${req.method} ${url.pathname}`);
    if (url.pathname === '/.well-known/openid-configuration') {
      return send(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      });
    }
    if (url.pathname === '/jwks') return send(res, 200, { keys: [] });
    return send(res, 404, { error: 'not_found' });
  })
  .listen(issPort, '127.0.0.1', () => console.log('issuer ready'));
STUBS

node "$WORK/stubs.cjs" "$RES_PORT" "$ISS_PORT" >"$WORK/stubs.log" 2>&1 &
STUB_PID=$!
stubs_up=0
for _ in $(seq 1 20); do
  if grep -q 'resolver ready' "$WORK/stubs.log" && grep -q 'issuer ready' "$WORK/stubs.log"; then stubs_up=1; break; fi
  sleep 0.5
done
check stubs_started "$stubs_up" "resolver 127.0.0.1:${RES_PORT}, issuer 127.0.0.1:${ISS_PORT}"
[ "$stubs_up" = 1 ] || exit 1

# ---- start the image ----
docker run -d --name "$NAME" --network host \
  -v "$HERE/egress-log.cjs:/smoke/egress-log.cjs:ro" \
  -v "$WORK/egress:/egress" \
  -e "PORT=${APP_PORT}" -e "HOSTNAME=0.0.0.0" \
  -e "NODE_OPTIONS=--require /smoke/egress-log.cjs" \
  -e "EGRESS_LOG=/egress/egress.log" \
  -e "TITANIUM_CONTROL_PLANE_URL=http://127.0.0.1:${RES_PORT}" \
  -e "WEBMAIL_BRAND_TOKEN=smoke-brand-token" \
  -e "OAUTH_ISSUER_URL=http://127.0.0.1:${ISS_PORT}" \
  -e "OAUTH_CLIENT_ID=smoke-client" \
  -e "JMAP_SERVER_URL=http://127.0.0.1:${ISS_PORT}" \
  -e "SESSION_SECRET=${SESSION_SECRET_VALUE}" \
  "$IMAGE" >/dev/null || { check container_started 0 "docker run failed"; exit 1; }

# 1. health within 120 s (a bounded wait for a container start, not a retry)
up=0
code=000
for _ in $(seq 1 60); do
  if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || echo false)" != true ]; then break; fi
  code="$(http_code "http://127.0.0.1:${APP_PORT}/api/health/live")"
  if [ "$code" = 200 ]; then up=1; break; fi
  sleep 2
done
check health_live "$up" "GET /api/health/live -> ${code}"
[ "$up" = 1 ] || exit 1

# 2. admin, setup and password routes are neutral 404s on a webmail host
denied=""
all_denied=1
for p in /admin /setup /api/admin/config /api/setup/state /api/auth/impersonate /api/auth/verify /settings/security; do
  c="$(http_code "http://${HOST_OK}:${APP_PORT}${p}")"
  denied="${denied} ${p}=${c}"
  [ "$c" = 404 ] || all_denied=0
done
check admin_paths_404 "$all_denied" "${denied# }"

# 3. a host the resolver does not know answers 404 (fails closed)
c="$(http_code "http://${HOST_BAD}:${APP_PORT}/login")"
check unknown_host_404 "$([ "$c" = 404 ] && echo 1 || echo 0)" "GET /login on an unknown host -> ${c}"

# 4. the login page of the webmail host
c="$(http_code -L "http://${HOST_OK}:${APP_PORT}/login")"
cp "$WORK/body" "$WORK/login.html" 2>/dev/null || : >"$WORK/login.html"
check login_page "$([ "$c" = 200 ] && echo 1 || echo 0)" "GET /login on ${HOST_OK} -> ${c}, $(wc -c <"$WORK/login.html") bytes"
if [ "$c" != 200 ]; then head -c 400 "$WORK/login.html"; echo; fi
check login_brand "$(grep -q 'Smoke Mail' "$WORK/login.html" && echo 1 || echo 0)" "the stub product name is in the login HTML"
check source_link "$(grep -qF "${SOURCE_URL}/tree/${COMMIT}" "$WORK/login.html" && echo 1 || echo 0)" "login HTML links ${SOURCE_URL}/tree/<commit>"

# 5. SSO start reaches the stub issuer and builds the authorize URL from its discovery document
c="$(http_code -X POST -H 'Content-Type: application/json' --data '{}' "http://${HOST_OK}:${APP_PORT}/api/auth/sso/start")"
auth_url="$(jq -r '.authorize_url // ""' "$WORK/body" 2>/dev/null || true)"
case "$auth_url" in
  "http://127.0.0.1:${ISS_PORT}/authorize?"*) ok=1 ;;
  *) ok=0 ;;
esac
check sso_start "$ok" "POST /api/auth/sso/start -> ${c}, authorize_url origin $(printf '%s' "$auth_url" | cut -d/ -f1-3)"

# 6. vendor words. The words are assembled here so this file does not trip a scan of itself.
U="Bul""wark"
S="Stal""wart"
WORD_PAT="${U}|${S}|${U^^}|${S^^}"
OTHER_PAT="${U}_|${U,,}mail\\.org|github\\.com/${U,,}mail"

hits="$(grep -nwE "$WORD_PAT" "$WORK/login.html" | cut -c1-160; grep -nE "$OTHER_PAT" "$WORK/login.html" | cut -c1-160)"
check login_vendor_words "$([ -z "$hits" ] && echo 1 || echo 0)" "$([ -z "$hits" ] && echo 'none in the login HTML' || echo 'found in the login HTML')"
[ -z "$hits" ] || printf '%s\n' "$hits" | head -20

# The static trees a visitor of a brand host can download, `public` and `.next/static`, are
# copied out of the container and scanned for a vendor word (scripts/titanium/static-vendor-scan.mjs).
# A word fails the build unless scripts/titanium/static-allowlist.txt lists the file, the word and
# why no end user can see it (MP-05-24). The scan prints each file that carries one, with a
# sample, so a failing run shows what to fix.
mkdir -p "$WORK/tree"
docker cp "$NAME:/app/public" "$WORK/tree/public" >/dev/null 2>&1 || true
docker cp "$NAME:/app/.next/static" "$WORK/tree/static" >/dev/null 2>&1 || true
scan_out="$WORK/static-scan.txt"
if [ -d "$WORK/tree/public" ] && [ -d "$WORK/tree/static" ]; then
  node "$HERE/static-vendor-scan.mjs" "$HERE/static-allowlist.txt" "public=$WORK/tree/public" ".next/static=$WORK/tree/static" >"$scan_out" 2>&1
  scan_rc=$?
else
  echo "static scan: the public or .next/static tree could not be copied out of the container" >"$scan_out"
  scan_rc=2
fi
cat "$scan_out"
for tree_label in public .next/static; do
  line="$(grep -m1 "^STATIC-VENDOR-SCAN ${tree_label}:" "$scan_out" || true)"
  case "$line" in
    *": 0 of "*) ok=1 ;;
    *) ok=0 ;;
  esac
  name="$(printf '%s' "$tree_label" | tr -c 'a-z' '_' | sed 's/^_*//; s/_*$//')_vendor_words"
  check "$name" "$ok" "${line:-no scan result (exit ${scan_rc})}"
done

# 6b. response headers (MP-05-24): no header name or value of the login page, an API answer
# and a static asset names a vendor. The words are the scan's, matched in any case (a header
# name arrives in whatever case the server wrote it). There is no allow-list for headers.
chunk_path="$(grep -oE '/_next/static/[^"]+\.js' "$WORK/login.html" | head -1)"
header_hits=""
header_names=""
for target in "/login" "/api/config" "$chunk_path"; do
  [ -n "$target" ] || continue
  curl -sS --max-time 30 -L -o /dev/null -D "$WORK/headers.txt" "${CURL_RESOLVE[@]}" "http://${HOST_OK}:${APP_PORT}${target}" 2>/dev/null || true
  tr -d '\r' <"$WORK/headers.txt" >"$WORK/headers.clean"
  names="$(grep -E '^[A-Za-z0-9-]+:' "$WORK/headers.clean" | cut -d: -f1 | sort -u | tr '\n' ' ')"
  echo "SMOKE headers ${target}: $(grep -cE '^[A-Za-z0-9-]+:' "$WORK/headers.clean") header line(s): ${names}"
  header_names="${header_names}${names}"
  found="$(grep -iE "${U}|${S}" "$WORK/headers.clean" | cut -c1-200 || true)"
  [ -z "$found" ] || header_hits="${header_hits}${target}: ${found}"$'\n'
done
if [ -n "$header_hits" ]; then
  check response_headers_clean 0 "a response header names a vendor"
  printf '%s' "$header_hits"
elif [ -n "$header_names" ]; then
  check response_headers_clean 1 "no vendor word in any header name or value of the login page, /api/config and a static chunk"
else
  check response_headers_clean 0 "no response headers were read"
fi

# 7. egress: only the stubs and the app itself may be a target
LOG="$WORK/egress/egress.log"
touch "$LOG"
sort -u "$LOG" >"$WORK/egress.sorted"
total="$(wc -l <"$WORK/egress.sorted" | tr -d ' ')"
unexpected="$(grep -Ev "^(connect 127\\.0\\.0\\.1:(${APP_PORT}|${RES_PORT}|${ISS_PORT})|lookup (127\\.0\\.0\\.1|localhost)|ipc .*)$" "$WORK/egress.sorted" || true)"
n_unexpected="$(printf '%s' "$unexpected" | grep -c . || true)"
echo "--- egress targets recorded ---"
cat "$WORK/egress.sorted"
echo "EGRESS-SUMMARY targets=${total} unexpected=${n_unexpected}"
check egress_hook_recorded "$(grep -q "^connect 127\\.0\\.0\\.1:${RES_PORT}\$" "$WORK/egress.sorted" && echo 1 || echo 0)" "the preload saw the connection to the stub resolver"
check egress_only_stubs "$([ "$n_unexpected" = 0 ] && echo 1 || echo 0)" "${n_unexpected} target(s) outside the stubs"
[ "$n_unexpected" = 0 ] || printf '%s\n' "$unexpected"

if [ "$FAILS" -ne 0 ]; then
  echo "smoke: ${FAILS} check(s) failed"
  exit 1
fi
echo "smoke: all checks passed"
