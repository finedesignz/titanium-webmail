import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import { encryptPayload } from '@/lib/auth/crypto';
import { generateCodeVerifierServer, generateCodeChallengeServer, generateStateServer } from '@/lib/oauth/pkce-server';
import { loggableError } from '@/lib/oauth/answer-summary';
import { getOauthResource, refreshTokenCookieName, refreshTokenServerCookieName } from '@/lib/oauth/tokens';
import { refreshTokenServer } from '@/lib/oauth/slot-renewal';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { getCookieOptions } from '@/lib/oauth/cookie-config';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { randomBytes } from 'node:crypto';
import { requestHost } from '@/lib/titanium/host';
import { neutralNotFound } from '@/lib/titanium/not-found';
import { resolveHost } from '@/lib/titanium/resolver';
import { CALLBACK_PATH, TITANIUM_SCOPES, getDiscovery, oidcEnv } from '@/lib/titanium/oidc';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { desktopHandoffTarget, isMobileCodeChallenge, mobileHandoffTarget } from '@/lib/auth/mobile-handoff';
import { desktopHandoffEnabled } from '@/lib/auth/desktop-handoff-server';

const SSO_PENDING_COOKIE = 'sso_pending';
const SSO_PENDING_MAX_AGE = 300; // 5 minutes

// Only the mobile app's own callback link may flow through the mobile
// handoff path (lib/auth/mobile-handoff.ts); without the guard the SSO
// complete route would be coerced into returning tokens to whatever
// caller-controlled URL the attacker chose.

export async function POST(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  try {
    if (!hasSessionSecret()) {
      return NextResponse.json({ error: 'SESSION_SECRET is required for SSO' }, { status: 500 });
    }

    // Titanium: the redirect_uri is derived from the validated request host and
    // is never taken from the request; only a resolver-confirmed webmail host
    // may start a sign-in.
    const host = requestHost(request.headers);
    const resolution = host ? await resolveHost(host) : null;
    if (!host || resolution?.status !== 'ok' || resolution.value.kind !== 'webmail') {
      return neutralNotFound();
    }
    const redirect_uri = `https://${host}${CALLBACK_PATH}`;
    const oidc = oidcEnv();
    if (!oidc) {
      return NextResponse.json({ error: 'OAuth misconfigured' }, { status: 500 });
    }

    const {
      locale,
      server_id: bodyServerId,
      mobile_redirect_uri: rawMobileRedirectUri,
      mobile_state: rawMobileState,
      mobile_code_challenge: rawMobileCodeChallenge,
      purpose: rawPurpose,
      slot: rawSlot,
      remember,
      fresh_login: freshLogin,
    } = await request.json();

    // `reauth` drives the step-up flow for device pairing: it forces a fresh
    // IdP login (prompt=login) and the /reauth/sso/complete handler sets the
    // short-lived pairing re-auth proof instead of logging the user in again.
    const isReauth = rawPurpose === 'reauth';

    const mobileRedirectUri =
      typeof rawMobileRedirectUri === 'string' && rawMobileRedirectUri
        ? rawMobileRedirectUri
        : null;
    const mobileState =
      typeof rawMobileState === 'string' && rawMobileState ? rawMobileState : null;
    if (mobileRedirectUri && !mobileHandoffTarget(mobileRedirectUri) && !desktopHandoffTarget(mobileRedirectUri)) {
      return NextResponse.json({ error: 'Invalid mobile_redirect_uri' }, { status: 400 });
    }
    // The desktop app's listener only ever gets a code. Without a challenge there'd be
    // tokens in the answer, on the way to a link.
    if (mobileRedirectUri && desktopHandoffTarget(mobileRedirectUri) && !isMobileCodeChallenge(rawMobileCodeChallenge)) {
      return NextResponse.json({ error: 'Invalid mobile_code_challenge' }, { status: 400 });
    }
    // The admin turned the desktop app's sign-in off here (a terminal server, say).
    if (mobileRedirectUri && desktopHandoffTarget(mobileRedirectUri) && !desktopHandoffEnabled()) {
      return NextResponse.json({ error: 'disabled' }, { status: 403 });
    }
    // An app build that sends a PKCE challenge gets a one-time code instead
    // of the tokens (lib/auth/handoff-store.ts). A malformed one is refused
    // rather than ignored, which would hand the tokens over in the link.
    const mobileCodeChallenge = mobileRedirectUri && rawMobileCodeChallenge != null && rawMobileCodeChallenge !== ''
      ? rawMobileCodeChallenge
      : null;
    if (mobileCodeChallenge !== null && !isMobileCodeChallenge(mobileCodeChallenge)) {
      return NextResponse.json({ error: 'Invalid mobile_code_challenge' }, { status: 400 });
    }

    const cookieStore = await cookies();

    // A re-auth must hit the IdP of the account being paired. The client
    // doesn't know that account's server id, so read it from the slot's
    // server cookie like pair/create does. Without it, deployments that only
    // configure OAuth per server (no global client/server) fail discovery.
    const reauthSlot =
      typeof rawSlot === 'number' && Number.isInteger(rawSlot) && rawSlot >= 0 && rawSlot < MAX_ACCOUNT_SLOTS ? rawSlot : 0;
    let serverId = typeof bodyServerId === 'string' && bodyServerId ? bodyServerId : null;
    if (!serverId && isReauth) {
      // The server that issued the slot's refresh token, as its sealed stamp
      // says (lib/oauth/slot-renewal.ts). Cookies that disagree with it name
      // no server to sign in at.
      const refreshToken = cookieStore.get(refreshTokenCookieName(reauthSlot))?.value;
      const bound = refreshToken
        ? await refreshTokenServer(cookieStore, reauthSlot, refreshToken)
        : { serverId: cookieStore.get(refreshTokenServerCookieName(reauthSlot))?.value || null };
      if (!bound) {
        logger.warn('SSO start: the slot\'s server cookie disagrees with its token');
        return NextResponse.json({ error: 'not_signed_in' }, { status: 401 });
      }
      serverId = bound.serverId;
    }

    const clientId = oidc.clientId;
    const resource = getOauthResource() || undefined;
    const metadata = await getDiscovery();

    if (!metadata) {
      return NextResponse.json({ error: 'OAuth discovery failed' }, { status: 502 });
    }

    // Generate PKCE + state server-side
    const codeVerifier = generateCodeVerifierServer();
    const codeChallenge = generateCodeChallengeServer(codeVerifier);
    const state = generateStateServer();
    // Bound to this sign-in: /complete requires the id_token to carry it.
    const nonce = randomBytes(24).toString('base64url');

    // Encrypt and store in httpOnly cookie. server_id is captured here so the
    // /complete handler reaches the same OAuth endpoint we used to authorize.
    // Mobile params are captured here so /complete knows to return tokens to
    // the caller (in the JSON response) instead of writing the usual server
    // cookies - and so the callback page can redirect back to the app.
    const pendingData = {
      state,
      code_verifier: codeVerifier,
      redirect_uri,
      nonce,
      // The host the sign-in started on: /complete refuses a callback on another.
      host,
      created_at: Date.now(),
      ...(serverId ? { server_id: serverId } : {}),
      // Who must answer (RFC 9207): /complete refuses a code from another issuer,
      // or from none; our provider always names itself.
      issuer: metadata.issuer,
      iss_required: true,
      ...(mobileRedirectUri ? { mobile_redirect_uri: mobileRedirectUri } : {}),
      ...(mobileState ? { mobile_state: mobileState } : {}),
      ...(mobileCodeChallenge ? { mobile_code_challenge: mobileCodeChallenge } : {}),
      // The re-auth completes into a grant for the phone paired to this slot.
      ...(isReauth ? { purpose: 'reauth', slot: reauthSlot } : {}),
      // "Remember me" left unticked: /complete writes cookies that end with
      // the browser session. Callers from before the choice remembered.
      ...(remember === false ? { remember: false } : {}),
    };

    const encrypted = encryptPayload(pendingData, 'sso-pending');
    const baseCookieOpts = getCookieOptions();
    cookieStore.set(SSO_PENDING_COOKIE, encrypted, {
      ...baseCookieOpts,
      maxAge: SSO_PENDING_MAX_AGE,
    });

    // Build the authorize URL from the discovered endpoint. Titanium: no
    // authorize override (OAUTH_AUTHORIZE_URL / oauthAuthorizeUrl) is read.
    const authUrl = new URL(metadata.authorization_endpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirect_uri);
    authUrl.searchParams.set('scope', TITANIUM_SCOPES);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('nonce', nonce);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    // RFC 8707: ask for a token for the configured API (#1461).
    if (resource) {
      authUrl.searchParams.set('resource', resource);
    }

    if (locale) {
      authUrl.searchParams.set('ui_locales', locale);
    }

    // Force a fresh credential entry for step-up re-auth. prompt=login asks
    // the IdP to re-authenticate even if it has an active session; honoring it
    // depends on the IdP supporting this OIDC param. Deliberately no max_age=0:
    // some IdPs (Authelia) re-evaluate max_age at the consent step and loop
    // back to login forever, and nothing on our side reads auth_time.
    // The same after a forgotten app lock PIN: the provider's session outlived it, and
    // someone at the device shouldn't walk back in through it (lib/app-lock/sign-out.ts).
    if (isReauth || freshLogin === true) {
      authUrl.searchParams.set('prompt', 'login');
    }

    return NextResponse.json({
      authorize_url: authUrl.toString(),
      state,
    });
  } catch (error) {
    logger.error('SSO start error', { error: loggableError(error) });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
