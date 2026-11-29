'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { withBasePath } from '@/lib/browser-navigation';
import {
  parseAppPasswordList,
  parseSetupInfo,
  setupCall,
  setupText,
  type AppPasswordEntry,
  type SetupEndpoint,
  type SetupInfo,
} from '@/lib/titanium/setup-api';

/**
 * Titanium Webmail: the "Set up phone/desktop" panel (WEB-07) and the
 * first-login banner (MAIL-06).
 *
 * Everything goes through the fork's own setup proxy (lib/titanium/setup-api.ts).
 * Nothing here sets, resets or asks for a mailbox password: native clients sign
 * in with the full address and an app password created on this page. A new app
 * password lives in component state only; it is never written to storage or a
 * cookie, and no timer or poll exists in this file.
 */

const defaultNavigate = (url: string) => window.location.assign(url);

const sectionClass = 'space-y-3 border-t border-border pt-6';
const headingClass = 'text-base font-semibold';
const mutedClass = 'text-sm text-muted-foreground';

// ---------------------------------------------------------------------------
// Mail settings
// ---------------------------------------------------------------------------

function securityLabel(security: string): string {
  return security.toUpperCase() === 'STARTTLS' ? setupText('settings.security_starttls') : setupText('settings.security_ssl');
}

function EndpointList({ title, endpoint, address }: { title: string; endpoint: SetupEndpoint; address: string }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-medium">{title}</h3>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{setupText('settings.server')}</dt>
        <dd className="break-all">{endpoint.host}</dd>
        <dt className="text-muted-foreground">{setupText('settings.port')}</dt>
        <dd>{endpoint.port}</dd>
        <dt className="text-muted-foreground">{setupText('settings.security')}</dt>
        <dd>{securityLabel(endpoint.security)}</dd>
        <dt className="text-muted-foreground">{setupText('settings.username')}</dt>
        <dd className="break-all">{address}</dd>
        <dt className="text-muted-foreground">{setupText('settings.password')}</dt>
        <dd>{setupText('settings.password_note')}</dd>
      </dl>
    </div>
  );
}

function MailSettings({ info }: { info: SetupInfo }) {
  return (
    <section className={sectionClass} aria-labelledby="ds-settings">
      <h2 id="ds-settings" className={headingClass}>{setupText('settings.heading')}</h2>
      <p className={mutedClass}>{setupText('settings.username_note')}</p>
      <EndpointList title={setupText('settings.incoming')} endpoint={info.imap} address={info.address} />
      <EndpointList title={setupText('settings.outgoing')} endpoint={info.smtp} address={info.address} />
      {(info.caldavUrl || info.carddavUrl) && (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{setupText('settings.dav_heading')}</h3>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
            {info.caldavUrl && (
              <>
                <dt className="text-muted-foreground">{setupText('settings.caldav')}</dt>
                <dd className="break-all" data-testid="caldav-url">{info.caldavUrl}</dd>
              </>
            )}
            {info.carddavUrl && (
              <>
                <dt className="text-muted-foreground">{setupText('settings.carddav')}</dt>
                <dd className="break-all" data-testid="carddav-url">{info.carddavUrl}</dd>
              </>
            )}
          </dl>
        </div>
      )}
    </section>
  );
}

function AutomaticSetup({ info }: { info: SetupInfo }) {
  if (!info.autoconfig) return null;
  return (
    <section className={sectionClass} aria-labelledby="ds-auto">
      <h2 id="ds-auto" className={headingClass}>{setupText('auto.heading')}</h2>
      <p className={mutedClass}>{setupText('auto.body', { address: info.address })}</p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Apple profile
// ---------------------------------------------------------------------------

type ProfileState = 'idle' | 'working' | 'unavailable' | 'error';

/** The returned link as an absolute URL on this page's own origin, or null. */
function sameOriginUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw, window.location.origin);
    return url.origin === window.location.origin ? url.toString() : null;
  } catch {
    return null;
  }
}

function AppleProfile({ info, navigate }: { info: SetupInfo; navigate: (url: string) => void }) {
  const [state, setState] = useState<ProfileState>('idle');

  const download = async () => {
    setState('working');
    const link = await setupCall('POST', 'mobileconfig-link');
    if (link.status === 503 && link.error === 'signing_not_configured') {
      setState('unavailable');
      return;
    }
    const url = link.ok && link.data && typeof link.data === 'object' ? sameOriginUrl((link.data as { url?: unknown }).url) : null;
    if (!url) {
      setState('error');
      return;
    }
    // The link route answers even while signing is off; the profile route
    // itself says so. Look before leaving the page.
    let check: Response;
    try {
      check = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    } catch {
      setState('error');
      return;
    }
    if (check.status === 503) {
      setState('unavailable');
      return;
    }
    if (!check.ok) {
      setState('error');
      return;
    }
    setState('idle');
    navigate(url);
  };

  return (
    <section className={sectionClass} aria-labelledby="ds-apple">
      <h2 id="ds-apple" className={headingClass}>{setupText('apple.heading')}</h2>
      <p className={mutedClass}>{setupText('apple.body', { address: info.address })}</p>
      <Button type="button" variant="outline" onClick={() => void download()} disabled={state === 'working'}>
        {state === 'working' ? setupText('apple.working') : setupText('apple.button')}
      </Button>
      {state === 'unavailable' && <p role="status" className="text-sm">{setupText('apple.unavailable')}</p>}
      {state === 'error' && <p role="alert" className="text-sm text-destructive">{setupText('apple.error')}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// App passwords
// ---------------------------------------------------------------------------

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
}

type ListState = { state: 'loading' } | { state: 'error' } | { state: 'ready'; items: AppPasswordEntry[] };

function AppPasswords({ info }: { info: SetupInfo }) {
  const max = info.appPasswordMax;
  const [list, setList] = useState<ListState>({ state: 'loading' });
  const [label, setLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const [capHit, setCapHit] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const result = await setupCall('GET', 'app-passwords');
    const items = result.ok ? parseAppPasswordList(result.data) : null;
    setList(items ? { state: 'ready', items } : { state: 'error' });
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const count = list.state === 'ready' ? list.items.length : 0;
  const atCap = capHit || count >= max;

  const create = async () => {
    const name = label.trim();
    if (name.length < 1 || name.length > 64) {
      setMessage(setupText('apppw.error_label'));
      return;
    }
    setMessage(null);
    setCreating(true);
    const result = await setupCall('POST', 'app-passwords', { label: name });
    setCreating(false);
    if (result.status === 409 && result.error === 'app_password_limit') {
      setCapHit(true);
      setCreated(null);
      await reload();
      return;
    }
    const password = result.ok && result.data && typeof result.data === 'object' ? (result.data as { password?: unknown }).password : null;
    if (typeof password !== 'string' || !password) {
      setMessage(setupText('apppw.error_create'));
      return;
    }
    setCapHit(false);
    setCreated(password);
    setCopied(false);
    setCopyFailed(false);
    setLabel('');
    await reload();
  };

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  };

  const revoke = async (entry: AppPasswordEntry) => {
    setMessage(null);
    setRevoking(entry.id);
    const result = await setupCall('DELETE', `app-passwords/${encodeURIComponent(entry.id)}`);
    setRevoking(null);
    // A 404 means it is already gone; the list is read again either way.
    if (!result.ok && result.status !== 404) setMessage(setupText('apppw.error_revoke'));
    setCapHit(false);
    await reload();
  };

  const capText = setupText('apppw.cap', { max });

  return (
    <section className={sectionClass} aria-labelledby="ds-apppw">
      <h2 id="ds-apppw" className={headingClass}>{setupText('apppw.heading')}</h2>
      <p className={mutedClass}>{setupText('apppw.intro')}</p>
      <p className="text-sm" data-testid="app-password-cap" role={capHit ? 'alert' : undefined}>{capText}</p>

      {created && (
        <div className="space-y-2 rounded-md border border-border p-3" data-testid="new-app-password">
          <h3 className="text-sm font-medium">{setupText('apppw.created_heading')}</h3>
          <p className={mutedClass}>{setupText('apppw.created_warning')}</p>
          <div className="flex gap-2">
            <Input
              readOnly
              value={created}
              aria-label={setupText('apppw.created_heading')}
              autoComplete="off"
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button type="button" variant="outline" onClick={() => void copy()}>
              {copied ? setupText('apppw.copied') : setupText('apppw.copy')}
            </Button>
          </div>
          {copyFailed && <p role="status" className="text-sm">{setupText('apppw.copy_failed')}</p>}
          <Button type="button" variant="ghost" onClick={() => setCreated(null)}>{setupText('apppw.done')}</Button>
        </div>
      )}

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!atCap && !creating) void create();
        }}
      >
        <div className="min-w-48 flex-1 space-y-1">
          <label htmlFor="ds-apppw-label" className="text-sm font-medium">{setupText('apppw.label')}</label>
          <Input
            id="ds-apppw-label"
            value={label}
            maxLength={64}
            autoComplete="off"
            placeholder={setupText('apppw.label_placeholder')}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
        <Button type="submit" disabled={atCap || creating || list.state !== 'ready'}>
          {creating ? setupText('apppw.creating') : setupText('apppw.create')}
        </Button>
      </form>
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}

      <h3 className="text-sm font-medium">{setupText('apppw.list_heading')}</h3>
      {list.state === 'loading' && <p className={mutedClass}>{setupText('page.loading')}</p>}
      {list.state === 'error' && <p role="alert" className="text-sm text-destructive">{setupText('apppw.error_list')}</p>}
      {list.state === 'ready' && list.items.length === 0 && <p className={mutedClass}>{setupText('apppw.empty')}</p>}
      {list.state === 'ready' && list.items.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border" data-testid="app-password-list">
          {list.items.map((entry) => (
            <li key={entry.id} className="flex items-center justify-between gap-3 px-3 py-2" data-testid="app-password-row">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{entry.label}</div>
                {entry.createdAt && <div className="text-xs text-muted-foreground">{setupText('apppw.created_on', { date: formatDate(entry.createdAt) })}</div>}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={setupText('apppw.revoke_named', { label: entry.label })}
                disabled={revoking === entry.id}
                onClick={() => void revoke(entry)}
              >
                {setupText('apppw.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Test email
// ---------------------------------------------------------------------------

type TestOutcome = 'sent' | 'delivered' | 'failed' | 'none' | 'rate_limited' | 'error' | 'error_check';

function TestEmail({ info }: { info: SetupInfo }) {
  const [outcome, setOutcome] = useState<TestOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    const result = await setupCall('POST', 'test-email');
    setBusy(false);
    setOutcome(result.ok ? 'sent' : result.status === 429 ? 'rate_limited' : 'error');
  };

  // One GET per click. There is no timer and no poll.
  const check = async () => {
    setBusy(true);
    const result = await setupCall('GET', 'test-email');
    setBusy(false);
    const status = result.ok && result.data && typeof result.data === 'object' ? (result.data as { status?: unknown }).status : null;
    if (!result.ok) setOutcome('error_check');
    else if (status === 'delivered' || status === 'sent' || status === 'failed') setOutcome(status);
    else setOutcome('none');
  };

  return (
    <section className={sectionClass} aria-labelledby="ds-test">
      <h2 id="ds-test" className={headingClass}>{setupText('test.heading')}</h2>
      <p className={mutedClass}>{setupText('test.body', { address: info.address })}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => void send()} disabled={busy}>{setupText('test.send')}</Button>
        <Button type="button" variant="ghost" onClick={() => void check()} disabled={busy}>{setupText('test.check')}</Button>
      </div>
      {outcome && (
        <p role="status" className="text-sm" data-testid="test-email-status">
          {setupText(`test.${outcome}` as const)}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

type PanelState = { state: 'loading' } | { state: 'ready'; info: SetupInfo } | { state: 'signin' } | { state: 'error' };

export function DeviceSetupPanel({ navigate = defaultNavigate }: { navigate?: (url: string) => void }) {
  const [panel, setPanel] = useState<PanelState>({ state: 'loading' });

  const load = useCallback(async () => {
    const result = await setupCall('GET', 'info');
    const info = result.ok ? parseSetupInfo(result.data) : null;
    setPanel(info ? { state: 'ready', info } : result.status === 401 ? { state: 'signin' } : { state: 'error' });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (panel.state === 'loading') return <p className={mutedClass} role="status">{setupText('page.loading')}</p>;
  if (panel.state === 'signin') {
    return (
      <div className="space-y-3" role="alert">
        <p className="text-sm">{setupText('page.signin_needed')}</p>
        <a className="text-sm underline underline-offset-2 text-primary" href={withBasePath('/login')}>{setupText('page.signin_link')}</a>
      </div>
    );
  }
  if (panel.state === 'error') {
    return (
      <div className="space-y-3" role="alert">
        <p className="text-sm text-destructive">{setupText('page.error')}</p>
        <Button type="button" variant="outline" onClick={() => { setPanel({ state: 'loading' }); void load(); }}>{setupText('page.retry')}</Button>
      </div>
    );
  }

  const { info } = panel;
  return (
    <div className="space-y-6" data-testid="device-setup">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{setupText('page.title')}</h1>
        <p className={mutedClass}>{setupText('page.intro', { address: info.address })}</p>
      </header>
      <MailSettings info={info} />
      <AutomaticSetup info={info} />
      <AppleProfile info={info} navigate={navigate} />
      <AppPasswords info={info} />
      <TestEmail info={info} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// First-login banner
// ---------------------------------------------------------------------------

/** Set for this tab once the control plane said there is nothing to show, so later page loads skip the call. */
const SETTLED_KEY = 'ttm-first-login-settled';

export function FirstLoginBannerView() {
  const pathname = usePathname() ?? '';
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const onSetupPage = /(^|\/)device-setup\/?$/.test(pathname);

  useEffect(() => {
    let skip = false;
    try {
      skip = window.sessionStorage.getItem(SETTLED_KEY) === '1';
    } catch {
      skip = false; // storage blocked: ask every time
    }
    if (skip || onSetupPage) return undefined;
    let live = true;
    void setupCall('GET', 'info').then((result) => {
      if (!live) return;
      const parsed = result.ok ? parseSetupInfo(result.data) : null;
      if (!parsed) return;
      if (parsed.firstLoginShow) {
        setInfo(parsed);
        return;
      }
      try {
        window.sessionStorage.setItem(SETTLED_KEY, '1');
      } catch {
        // storage blocked: the call repeats on the next page load
      }
    });
    return () => {
      live = false;
    };
  }, [onSetupPage]);

  if (!info || dismissed || onSetupPage) return null;

  const dismiss = () => {
    setDismissed(true);
    void setupCall('POST', 'first-login', { action: 'dismiss' });
    try {
      window.sessionStorage.setItem(SETTLED_KEY, '1');
    } catch {
      // storage blocked: the control plane keeps the dismissal
    }
  };

  return (
    <div
      role="region"
      aria-label={setupText('banner.text', { productName: info.productName })}
      data-testid="first-login-banner"
      className="fixed inset-x-4 bottom-10 z-40 mx-auto flex max-w-xl flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-background p-3 text-sm text-foreground shadow-md print:hidden"
    >
      <span>{setupText('banner.text', { productName: info.productName })}</span>
      <span className="flex items-center gap-2">
        <a
          href={withBasePath('/device-setup')}
          className="inline-flex h-8 items-center rounded-md bg-primary px-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {setupText('banner.open')}
        </a>
        <Button type="button" variant="ghost" size="xs" onClick={dismiss}>{setupText('banner.dismiss')}</Button>
      </span>
    </div>
  );
}
