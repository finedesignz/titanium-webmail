import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Tasks 2 and 3 of MP-05-15: the device setup panel (settings, Apple profile,
// app passwords, test email) and the first-login banner, against a fake control
// plane that follows the MP-05-17 and MP-05-16 contract. The fake sits behind
// the fork's proxy URLs (/api/titanium/setup/*); the proxy itself is covered by
// setup-proxy.test.ts. Nothing here talks to a real service.

let pathname = '/en/mail';
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
}));

import { DeviceSetupPanel, FirstLoginBannerView } from '@/lib/titanium/device-setup';
import { setupInfoBody } from './fixtures';

const PROFILE_URL = 'https://localhost:3000/api/webmail-setup/profile/sealed-link';
const GENERATED = 'generated-value-7Qx9';
const ORIGIN = window.location.origin;

interface Call {
  method: string;
  path: string;
  body: unknown;
}

interface Plane {
  passwords: Array<{ id: string; label: string; createdAt: string }>;
  max: number;
  forceLimit: boolean;
  firstLoginShow: boolean;
  link: () => Response;
  profile: () => Response;
  testStatus: string;
  infoStatuses: number[];
  renewOk: boolean;
  calls: Call[];
}

function res(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function installPlane(overrides: Partial<Plane> = {}): Plane {
  let counter = 0;
  const plane: Plane = {
    passwords: [],
    max: 5,
    forceLimit: false,
    firstLoginShow: true,
    link: () => res({ url: PROFILE_URL.replace('https://localhost:3000', ORIGIN) }),
    profile: () => new Response('<plist/>', { status: 200, headers: { 'content-type': 'application/x-apple-aspen-config' } }),
    testStatus: 'sent',
    infoStatuses: [],
    renewOk: true,
    calls: [],
    ...overrides,
  };

  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), ORIGIN);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    plane.calls.push({ method, path: url.pathname + url.search, body });

    if (url.pathname === '/api/auth/token') return plane.renewOk ? res({ access_token: 'x', expires_in: 3600 }) : res({ error: 'No refresh token' }, 401);
    if (url.pathname.startsWith('/api/webmail-setup/profile/')) return plane.profile();

    const route = url.pathname.replace('/api/titanium/setup/', '');
    if (route === 'info' && method === 'GET') {
      const status = plane.infoStatuses.shift();
      if (status) return res({ error: 'no_access_token' }, status);
      return res(setupInfoBody({ appPasswords: { max: plane.max }, firstLogin: { show: plane.firstLoginShow, testMail: { status: 'none' } } }));
    }
    if (route === 'mobileconfig-link' && method === 'POST') return plane.link();
    if (route === 'first-login' && method === 'POST') return res({ ok: true });
    if (route === 'test-email' && method === 'POST') return res({ status: 'sent' });
    if (route === 'test-email' && method === 'GET') return res({ status: plane.testStatus });
    if (route === 'app-passwords' && method === 'GET') return res({ appPasswords: plane.passwords });
    if (route === 'app-passwords' && method === 'POST') {
      if (plane.forceLimit || plane.passwords.length >= plane.max) return res({ error: 'app_password_limit' }, 409);
      counter += 1;
      const entry = { id: `00000000-0000-4000-8000-00000000000${counter}`, label: String((body as { label: string }).label), createdAt: '2026-11-29T10:00:00Z' };
      plane.passwords.push(entry);
      return res({ ...entry, password: GENERATED }, 201);
    }
    if (route.startsWith('app-passwords/') && method === 'DELETE') {
      const id = route.split('/')[1];
      const index = plane.passwords.findIndex((entry) => entry.id === id);
      if (index < 0) return res({ error: 'not_found' }, 404);
      plane.passwords.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected request: ${method} ${url.pathname}`);
  }));
  return plane;
}

function seed(count: number): Plane['passwords'] {
  return Array.from({ length: count }, (_, i) => ({
    id: `11111111-1111-4111-8111-11111111111${i}`,
    label: `Device ${i + 1}`,
    createdAt: '2026-11-20T10:00:00Z',
  }));
}

const callsTo = (plane: Plane, method: string, route: string) =>
  plane.calls.filter((call) => call.method === method && call.path === `/api/titanium/setup/${route}`);

async function renderPanel(plane: Plane, navigate = vi.fn()) {
  const view = render(<DeviceSetupPanel navigate={navigate} />);
  await screen.findByRole('heading', { name: 'App passwords' });
  // The list is read and drawn (create stays disabled until then).
  await waitFor(() => expect(screen.queryByText('Loading your settings...')).toBeNull());
  expect(callsTo(plane, 'GET', 'app-passwords').length).toBeGreaterThan(0);
  return { ...view, navigate };
}

beforeEach(() => {
  pathname = '/en/mail';
  window.sessionStorage.clear();
  window.localStorage.clear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('settings', () => {
  it('renders the control plane answer as the settings list', async () => {
    const plane = installPlane();
    await renderPanel(plane);
    const text = document.body.textContent ?? '';

    expect(text).toContain('x@a.test');
    expect(text).toContain('mail.a.test');
    expect(text).toContain('993');
    expect(text).toContain('587');
    expect(text).toContain('SSL/TLS');
    expect(text).toContain('STARTTLS');
    expect(screen.getByTestId('caldav-url').textContent).toBe('https://w.a.test/dav/cal');
    expect(screen.getByTestId('carddav-url').textContent).toBe('https://w.a.test/dav/card');
    // C-11: the username is the full address, the password an app password made here.
    expect(text).toContain('Your username is your full mailbox address.');
    expect(text).toContain('Use an app password. You create one on this page');
    // The automatic setup note for Thunderbird and Outlook.
    expect(text).toMatch(/Thunderbird and Outlook/);
  });

  it('leaves out calendar and contacts when the control plane gives none', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const route = new URL(String(input), ORIGIN).pathname.replace('/api/titanium/setup/', '');
      if (route === 'info') return res(setupInfoBody({ caldav: undefined, carddav: undefined, autoconfig: false }));
      return res({ appPasswords: [] });
    }));
    render(<DeviceSetupPanel navigate={vi.fn()} />);
    await screen.findByRole('heading', { name: 'App passwords' });
    expect(screen.queryByTestId('caldav-url')).toBeNull();
    expect(screen.queryByTestId('carddav-url')).toBeNull();
    expect(screen.queryByText('Automatic setup')).toBeNull();
  });

  it('sets, resets and asks for no mailbox password (C-1)', async () => {
    const plane = installPlane({ passwords: seed(2) });
    const { container } = await renderPanel(plane);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.querySelector('input[autocomplete="new-password"], input[autocomplete="current-password"]')).toBeNull();
    // Every control and link that mentions a password is about an app password.
    const controls = [...container.querySelectorAll('button, a, input, label')];
    for (const control of controls) {
      const name = `${control.textContent ?? ''} ${control.getAttribute('aria-label') ?? ''} ${control.getAttribute('placeholder') ?? ''}`;
      if (/password/i.test(name)) expect(name, name).toMatch(/app password/i);
    }
    expect(document.body.textContent ?? '').not.toMatch(/(reset|change|forgot|set a|choose a|enter your)\s+(your\s+)?(mailbox\s+)?password/i);
    expect(plane.calls.filter((call) => /password/i.test(call.path) && !call.path.endsWith('/app-passwords') && call.method !== 'DELETE')).toEqual([]);
  });
});

describe('Apple profile', () => {
  it('requests a link and then goes to the returned address on this host', async () => {
    const plane = installPlane();
    const { navigate } = await renderPanel(plane);
    fireEvent.click(screen.getByRole('button', { name: 'Download profile' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/api/webmail-setup/profile/sealed-link`);
    expect(callsTo(plane, 'POST', 'mobileconfig-link')).toHaveLength(1);
  });

  it('shows a neutral message and downloads nothing when signing is not configured (link route)', async () => {
    const plane = installPlane({ link: () => res({ error: 'signing_not_configured' }, 503) });
    const { navigate } = await renderPanel(plane);
    fireEvent.click(screen.getByRole('button', { name: 'Download profile' }));
    expect(await screen.findByText('The profile is not available yet.')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('shows the same message when the profile route itself answers 503', async () => {
    const plane = installPlane({ profile: () => res({ error: 'signing_not_configured' }, 503) });
    const { navigate } = await renderPanel(plane);
    fireEvent.click(screen.getByRole('button', { name: 'Download profile' }));
    expect(await screen.findByText('The profile is not available yet.')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('refuses a link that leads to another host', async () => {
    const plane = installPlane({ link: () => res({ url: 'https://evil.test/profile' }) });
    const { navigate } = await renderPanel(plane);
    fireEvent.click(screen.getByRole('button', { name: 'Download profile' }));
    expect(await screen.findByText('The profile could not be prepared. Try again in a moment.')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(plane.calls.some((call) => call.path.includes('evil.test'))).toBe(false);
  });
});

describe('app passwords', () => {
  it('creates one, shows it once with a copy button, and never stores it', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const plane = installPlane();
    const { unmount } = await renderPanel(plane);

    fireEvent.change(screen.getByLabelText('Name for this device'), { target: { value: 'My phone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create app password' }));

    const shown = await screen.findByTestId('new-app-password');
    expect((within(shown).getByLabelText('Your new app password') as HTMLInputElement).value).toBe(GENERATED);
    expect(callsTo(plane, 'POST', 'app-passwords')[0].body).toEqual({ label: 'My phone' });

    fireEvent.click(within(shown).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(GENERATED));

    // The list shows the label, never the secret.
    const rows = await screen.findAllByTestId('app-password-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('My phone');
    expect(rows[0].textContent).not.toContain(GENERATED);

    // Nowhere it could outlive the page.
    for (const call of setItem.mock.calls) expect(String(call[1])).not.toContain(GENERATED);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(GENERATED);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(GENERATED);
    expect(document.cookie).not.toContain(GENERATED);

    // Done hides it; a fresh page never has it.
    fireEvent.click(within(shown).getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('new-app-password')).toBeNull();
    expect(document.body.innerHTML).not.toContain(GENERATED);
    unmount();
    await renderPanel(plane);
    expect(document.body.innerHTML).not.toContain(GENERATED);
  });

  it('lists label and created date and revokes one', async () => {
    const plane = installPlane({ passwords: seed(2) });
    await renderPanel(plane);

    const rows = await screen.findAllByTestId('app-password-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Device 1');
    expect(rows[0].textContent).toContain('2026');

    fireEvent.click(screen.getByRole('button', { name: 'Revoke Device 1' }));
    await waitFor(() => expect(screen.queryByText('Device 1')).toBeNull());
    expect(callsTo(plane, 'DELETE', 'app-passwords/11111111-1111-4111-8111-111111111110')).toHaveLength(1);
    expect(screen.getAllByTestId('app-password-row')).toHaveLength(1);
    // The row went because the re-read list omitted it.
    expect(callsTo(plane, 'GET', 'app-passwords').length).toBeGreaterThanOrEqual(2);
  });

  it('states the cap in plain words and disables create at the cap', async () => {
    const plane = installPlane({ passwords: seed(5), max: 5 });
    await renderPanel(plane);
    expect(screen.getByTestId('app-password-cap').textContent).toBe('You can have up to 5 app passwords.');
    await screen.findAllByTestId('app-password-row');
    expect((screen.getByRole('button', { name: 'Create app password' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('takes the number from the control plane', async () => {
    const plane = installPlane({ max: 3 });
    await renderPanel(plane);
    expect(screen.getByTestId('app-password-cap').textContent).toBe('You can have up to 3 app passwords.');
  });

  it('maps a 409 app_password_limit to the same sentence and shows no password field', async () => {
    const plane = installPlane({ passwords: seed(2), forceLimit: true });
    await renderPanel(plane);
    await screen.findAllByTestId('app-password-row');
    fireEvent.change(screen.getByLabelText('Name for this device'), { target: { value: 'One more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create app password' }));

    await waitFor(() => expect(screen.getByTestId('app-password-cap').getAttribute('role')).toBe('alert'));
    expect(screen.getByTestId('app-password-cap').textContent).toBe('You can have up to 5 app passwords.');
    expect(screen.queryByTestId('new-app-password')).toBeNull();
    expect(document.body.innerHTML).not.toContain(GENERATED);
    expect((screen.getByRole('button', { name: 'Create app password' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('refuses an empty name without a call', async () => {
    const plane = installPlane();
    await renderPanel(plane);
    fireEvent.click(screen.getByRole('button', { name: 'Create app password' }));
    expect(await screen.findByText('Enter a name of 1 to 64 characters.')).toBeTruthy();
    expect(callsTo(plane, 'POST', 'app-passwords')).toHaveLength(0);
  });
});

describe('test email', () => {
  it('sends once, then reads the status with one request per click', async () => {
    const plane = installPlane({ testStatus: 'delivered' });
    await renderPanel(plane);

    fireEvent.click(screen.getByRole('button', { name: 'Send test email' }));
    expect(await screen.findByText(/^Sent\./)).toBeTruthy();
    expect(callsTo(plane, 'POST', 'test-email')).toHaveLength(1);
    expect(callsTo(plane, 'GET', 'test-email')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByText(/^Delivered\./)).toBeTruthy();
    expect(callsTo(plane, 'GET', 'test-email')).toHaveLength(1);

    plane.testStatus = 'failed';
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByText('Delivery failed.')).toBeTruthy();
    expect(callsTo(plane, 'GET', 'test-email')).toHaveLength(2);
  });

  it('says so when a test email was sent a moment ago (429)', async () => {
    const plane = installPlane();
    await renderPanel(plane);
    const original = fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/test-email') && init?.method === 'POST' ? res({ error: 'rate_limited' }, 429) : original(input, init)));
    fireEvent.click(screen.getByRole('button', { name: 'Send test email' }));
    expect(await screen.findByText('A test email was sent a moment ago. Try again in a minute.')).toBeTruthy();
  });

  it('has no timer, interval or animation-frame loop in the panel code', () => {
    for (const file of ['device-setup.tsx', 'setup-api.ts']) {
      const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(source, file).not.toMatch(/\b(setInterval|setTimeout|requestAnimationFrame|requestIdleCallback)\b/);
    }
  });
});

describe('sign-in state', () => {
  it('renews the access token once after a 401 and then loads', async () => {
    const plane = installPlane({ infoStatuses: [401] });
    await renderPanel(plane);
    expect(plane.calls.filter((call) => call.path === '/api/auth/token?slot=0&force=true' && call.method === 'PUT')).toHaveLength(1);
    expect(callsTo(plane, 'GET', 'info')).toHaveLength(2);
  });

  it('asks the user to sign in again when the token cannot be renewed', async () => {
    installPlane({ infoStatuses: [401], renewOk: false });
    render(<DeviceSetupPanel navigate={vi.fn()} />);
    expect(await screen.findByText('Your session has ended. Sign in again to continue.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
  });
});

describe('first-login banner', () => {
  it('shows a link to /device-setup while the control plane says show', async () => {
    const plane = installPlane({ firstLoginShow: true });
    render(<FirstLoginBannerView />);
    const banner = await screen.findByTestId('first-login-banner');
    expect(banner.textContent).toContain('Set up Acme Mail on your phone or computer.');
    expect(within(banner).getByRole('link', { name: 'Open setup' }).getAttribute('href')).toBe('/device-setup');
    expect(callsTo(plane, 'GET', 'info')).toHaveLength(1);
  });

  it('shows nothing when show is false, and does not ask again in this tab', async () => {
    const plane = installPlane({ firstLoginShow: false });
    const first = render(<FirstLoginBannerView />);
    await waitFor(() => expect(callsTo(plane, 'GET', 'info')).toHaveLength(1));
    await waitFor(() => expect(window.sessionStorage.getItem('ttm-first-login-settled')).toBe('1'));
    expect(screen.queryByTestId('first-login-banner')).toBeNull();
    first.unmount();

    render(<FirstLoginBannerView />);
    expect(screen.queryByTestId('first-login-banner')).toBeNull();
    expect(callsTo(plane, 'GET', 'info')).toHaveLength(1);
  });

  it('posts dismiss, hides the banner, and a later render with show false keeps it hidden', async () => {
    const plane = installPlane({ firstLoginShow: true });
    const first = render(<FirstLoginBannerView />);
    const banner = await screen.findByTestId('first-login-banner');
    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss' }));

    expect(screen.queryByTestId('first-login-banner')).toBeNull();
    await waitFor(() => expect(callsTo(plane, 'POST', 'first-login')).toHaveLength(1));
    expect(callsTo(plane, 'POST', 'first-login')[0].body).toEqual({ action: 'dismiss' });
    first.unmount();

    plane.firstLoginShow = false;
    window.sessionStorage.clear();
    render(<FirstLoginBannerView />);
    await waitFor(() => expect(callsTo(plane, 'GET', 'info')).toHaveLength(2));
    expect(screen.queryByTestId('first-login-banner')).toBeNull();
  });

  it('stays out of the way on the setup page itself', async () => {
    pathname = '/device-setup';
    const plane = installPlane({ firstLoginShow: true });
    render(<FirstLoginBannerView />);
    expect(screen.queryByTestId('first-login-banner')).toBeNull();
    expect(callsTo(plane, 'GET', 'info')).toHaveLength(0);
  });

  it('draws nothing when the control plane cannot be read', async () => {
    const plane = installPlane({ infoStatuses: [503] });
    render(<FirstLoginBannerView />);
    await waitFor(() => expect(callsTo(plane, 'GET', 'info')).toHaveLength(1));
    expect(screen.queryByTestId('first-login-banner')).toBeNull();
  });
});
