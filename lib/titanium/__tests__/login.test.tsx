import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// C-1: no mailbox password exists, so the login page on a webmail host offers
// the SSO button and nothing else: no username or password form, no
// forgot-password link, no password-change entry. The config below is what
// /api/config answers for a webmail host (resolver.test.ts asserts the same
// fields on the real route).

vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Acme Mail',
    isLoading: false,
    error: null,
    jmapServerUrl: 'https://w.a.test',
    jmapServers: [],
    jmapServerAutoPickByDomain: false,
    oauthEnabled: true,
    oauthOnly: true,
    oauthPasswordFallbackEnabled: false,
    oauthClientId: 'titanium-webmail',
    oauthIssuerUrl: 'https://app.test',
    loginForgotPasswordUrl: '',
    accountManagementUrl: '',
    loginShowTotp: false,
    loginShowTokenLogin: false,
    allowCustomJmapEndpoint: false,
    autoSsoEnabled: false,
    devMode: false,
    demoMode: false,
  }),
}));

const { default: LoginPage } = await import('@/app/(main)/[locale]/login/page');

const METADATA = {
  issuer: 'https://app.test',
  authorization_endpoint: 'https://app.test/oidc/authorize',
  token_endpoint: 'https://app.test/oidc/token',
};

beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/auth/oauth/metadata')) return new Response(JSON.stringify(METADATA), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('login page on a webmail host', () => {
  it('renders only the SSO button', async () => {
    const { container } = render(<LoginPage />);
    expect(await screen.findByRole('button', { name: /sign_in_sso/ }, { timeout: 10000 })).toBeTruthy();

    // No password input and no username or password form.
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.querySelector('#password')).toBeNull();
    expect(container.querySelector('form')).toBeNull();
    // No forgot-password link and no password toggle or change entry.
    expect(screen.queryByTestId('login-forgot-password')).toBeNull();
    expect(screen.queryByText(/forgot_password|password_toggle|password_label|change_password/i)).toBeNull();
  }, 30_000);
});
