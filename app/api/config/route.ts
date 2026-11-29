import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { configManager } from '@/lib/admin/config-manager';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { getOauthResource } from '@/lib/oauth/tokens';
import { httpOrMailtoOrEmpty, httpUrlOrEmpty } from '@/lib/config-validation';
import { pickRequestHost, type BrandingOverrideKey } from '@/lib/admin/domain-branding';
import { neutralNotFound } from '@/lib/titanium/not-found';
import { sourceCodeHref } from '@/lib/titanium/source-link';
import { resolveWebmailBranding } from '@/lib/titanium/resolver';
import { TITANIUM_SCOPES, oidcEnv } from '@/lib/titanium/oidc';
import { isNoThirdPartyTrafficOn } from '@/lib/admin/third-party-mode';
import { parsePluginFrameLabel } from '@/lib/plugin-sandbox/frame-origin';
import { browserErrorSettings } from '@/lib/error-reporting/settings';
import { parseTrustedAuthservIds } from '@/lib/trusted-authserv';

/**
 * Runtime configuration endpoint
 *
 * This endpoint serves configuration values that can be set at runtime
 * via environment variables or admin dashboard overrides, enabling
 * post-build configuration for Docker deployments.
 *
 * Titanium: the answer is per request host. The brand comes from the control
 * plane resolver only (lib/titanium/resolver.ts); a host that does not resolve
 * to a webmail host gets a neutral 404, never a default brand. The JMAP server
 * URL is the request origin, the issuer and client id come from
 * OAUTH_ISSUER_URL and OAUTH_CLIENT_ID, and sign-in is SSO only (no password
 * form, no forgot-password or password-change entry).
 */
export async function GET(request: NextRequest) {
  logger.debug('Config requested');
  await configManager.ensureLoaded();

  const host = pickRequestHost(request);
  const brand = await resolveWebmailBranding(host);
  if (!host || !brand) return neutralNotFound();

  // Titanium: branding fields come from the resolver result only. The global
  // admin/env chain is never consulted, so no host shows another host's brand
  // or the upstream default.
  const branded = (key: BrandingOverrideKey): string => {
    const value = brand[key];
    return typeof value === 'string' ? value : '';
  };

  const appName = branded('appName');
  // The browser reaches JMAP on the host it loaded the page from; the edge
  // routes it to the mail server, whose own address never leaves the server.
  const jmapServerUrl = `https://${host}`;
  const oidc = oidcEnv();
  const oauthEnabled = true;
  const oauthOnly = true;
  const oauthPasswordFallbackEnabled = false;
  const stalwartFeaturesEnabled = configManager.get<boolean>('stalwartFeaturesEnabled', true);
  const stalwartJmapPassthroughEnabled =
    stalwartFeaturesEnabled && configManager.get<boolean>('stalwartJmapPassthroughEnabled', true);
  const allowedFrameAncestors = configManager.get<string>('allowedFrameAncestors', '');

  return NextResponse.json(
    {
      appName,
      jmapServerUrl,
      oauthEnabled,
      oauthOnly,
      oauthPasswordFallbackEnabled,
      oauthClientId: oidc?.clientId ?? '',
      oauthIssuerUrl: oidc?.issuer ?? '',
      oauthScopes: TITANIUM_SCOPES,
      oauthResource: getOauthResource(),
      rememberMeEnabled: hasSessionSecret(),
      settingsSyncEnabled: configManager.get<boolean>('settingsSyncEnabled', false) && hasSessionSecret(),
      stalwartFeaturesEnabled,
      stalwartJmapPassthroughEnabled,
      devMode: false,
      faviconUrl: branded('faviconUrl'),
      appLogoLightUrl: branded('appLogoLightUrl'),
      appLogoDarkUrl: branded('appLogoDarkUrl'),
      loginLogoLightUrl: branded('loginLogoLightUrl'),
      loginLogoDarkUrl: branded('loginLogoDarkUrl'),
      loginCompanyName: branded('loginCompanyName'),
      // The host's two accent colours (primary of light and dark mode), or null.
      brandPalette: brand.palette ?? null,
      loginImprintUrl: branded('loginImprintUrl'),
      loginPrivacyPolicyUrl: branded('loginPrivacyPolicyUrl'),
      loginWebsiteUrl: branded('loginWebsiteUrl'),
      loginUsernamePlaceholder: branded('loginUsernamePlaceholder'),
      // No mailbox password exists, so no forgot-password entry either.
      loginForgotPasswordUrl: '',
      loginLogoMaxHeight: configManager.get<string>('loginLogoMaxHeight', ''),
      loginLogoMaxWidth: configManager.get<string>('loginLogoMaxWidth', ''),
      loginShowHeading: configManager.get<boolean>('loginShowHeading', true),
      loginShowSubtitle: configManager.get<boolean>('loginShowSubtitle', true),
      loginShowTotp: false,
      loginShowTokenLogin: false,
      desktopBrowserSignIn: configManager.get<boolean>('desktopBrowserSignIn', true),
      loginShowRememberMe: configManager.get<boolean>('loginShowRememberMe', false),
      // Session cookies hold the unticked sign-in, sealed like a remembered one.
      browserSessionSignIn: configManager.get<boolean>('browserSessionSignIn', false) && hasSessionSecret(),
      loginShowVersion: configManager.get<boolean>('loginShowVersion', true),
      demoMode: false,
      allowCustomJmapEndpoint: false,
      // One server per host: the request origin above.
      jmapServers: [],
      jmapServerAutoPickByDomain: false,
      autoSsoEnabled: configManager.get<boolean>('autoSsoEnabled', false),
      embeddedMode: !!allowedFrameAncestors && allowedFrameAncestors !== "'none'",
      parentOrigin: configManager.get<string>('parentOrigin', ''),
      // AGPL s13: the source of exactly what runs (SOURCE_CODE_URL at GIT_COMMIT).
      sourceCodeUrl: sourceCodeHref(),
      // Accessibility and help links, per domain like the legal links.
      accessibilityStatementUrl: httpUrlOrEmpty(branded('accessibilityStatementUrl')),
      accessibilityFeedbackUrl: httpOrMailtoOrEmpty(branded('accessibilityFeedbackUrl')),
      helpUrl: httpUrlOrEmpty(branded('helpUrl')),
      easyReadUrl: httpUrlOrEmpty(branded('easyReadUrl')),
      signLanguageUrl: httpUrlOrEmpty(branded('signLanguageUrl')),
      // No password to manage: no account-management entry.
      accountManagementUrl: '',
      accountManagementLabel: '',
      // Whose Authentication-Results the sender check acts on (lib/trusted-authserv.ts).
      trustedAuthservIds: parseTrustedAuthservIds(configManager.get<string>('trustedAuthservIds', '')),
      // Where the browser loads privileged plugin frames from (lib/plugin-sandbox/frame-origin.ts).
      pluginFrameSubdomain: parsePluginFrameLabel(configManager.get<string>('pluginFrameSubdomain', '')),
      // Browser-side switches of lib/outgoing-hosts.ts read this (#903).
      noThirdPartyTraffic: await isNoThirdPartyTrafficOn(),
      // Error reporting (lib/error-reporting/client.ts): off unless a DSN is
      // set or this server counts errors. The DSN is public by design.
      errorReporting: await browserErrorSettings(),
    },
    {
      // Runtime settings can change without new asset URLs. Prevent stale
      // browser/proxy responses, retaining Vary for host-specific branding.
      headers: {
        Vary: 'Host',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'CDN-Cache-Control': 'no-store',
      },
    },
  );
}
