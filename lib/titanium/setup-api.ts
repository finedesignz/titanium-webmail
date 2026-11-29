/**
 * Titanium Webmail: the device setup contract, shared by the server proxy
 * (app/api/titanium/setup/[...path]/route.ts) and the browser panel
 * (lib/titanium/device-setup.tsx). No server-only imports: this file is bundled
 * into the browser.
 *
 * The control plane routes (MP-05-16, MP-05-17) live under
 * <TITANIUM_CONTROL_PLANE_URL>/api/webmail-setup/. The fork reaches them only
 * through its own server route, which holds the allow-list below.
 */

import en from '@/lib/titanium/messages/en.json';
import { withBasePath } from '@/lib/browser-navigation';

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export type SetupMessageKey = keyof typeof en;

/** A message with `{name}` placeholders filled. The brand name arrives as a variable, never as text. */
export function setupText(key: SetupMessageKey, vars: Record<string, string | number> = {}): string {
  return String(en[key]).replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

// ---------------------------------------------------------------------------
// Allow-list (server proxy)
// ---------------------------------------------------------------------------

export const SETUP_PROXY_PATH = '/api/titanium/setup';

type Method = 'GET' | 'POST' | 'DELETE';

/** The only control-plane paths the proxy forwards, with the methods each accepts. */
const FIXED_ROUTES = new Map<string, readonly Method[]>([
  ['info', ['GET']],
  ['first-login', ['GET', 'POST']],
  ['test-email', ['GET', 'POST']],
  ['app-passwords', ['GET', 'POST']],
  ['mobileconfig-link', ['POST']],
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The control-plane path (relative to /api/webmail-setup/) for a request, or
 * null when the path or method is not on the allow-list. The result is a
 * constant from the table above, or `app-passwords/<uuid>` where the id has
 * been checked against the UUID pattern: the raw path is never joined.
 */
export function resolveSetupTarget(method: string, segments: readonly string[]): string | null {
  const verb = method.toUpperCase() as Method;
  if (segments.length === 1) {
    const allowed = FIXED_ROUTES.get(segments[0]);
    return allowed && allowed.includes(verb) ? segments[0] : null;
  }
  if (segments.length === 2 && segments[0] === 'app-passwords' && verb === 'DELETE' && UUID_RE.test(segments[1])) {
    return `app-passwords/${segments[1].toLowerCase()}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Response shapes (the contract the fork expects from the control plane)
// ---------------------------------------------------------------------------

export interface SetupEndpoint {
  host: string;
  port: number;
  /** "SSL" or "STARTTLS" (read from `socket`, or `security`). */
  security: string;
}

export interface SetupInfo {
  address: string;
  productName: string;
  imap: SetupEndpoint;
  smtp: SetupEndpoint;
  caldavUrl: string | null;
  carddavUrl: string | null;
  autoconfig: boolean;
  firstLoginShow: boolean;
  testMailStatus: string | null;
  appPasswordMax: number;
}

export interface AppPasswordEntry {
  id: string;
  label: string;
  createdAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEndpoint(raw: unknown): SetupEndpoint | null {
  if (!isRecord(raw)) return null;
  const { host, port } = raw;
  const security = raw.socket ?? raw.security;
  if (typeof host !== 'string' || !host) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof security !== 'string' || !security) return null;
  return { host, port, security };
}

/** A DAV URL given as a string or as `{url}`; anything else is absent. */
function parseDavUrl(raw: unknown): string | null {
  const value = isRecord(raw) ? raw.url : raw;
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? value : null;
  } catch {
    return null;
  }
}

/** GET info body -> SetupInfo, or null when a required field is missing or malformed. */
export function parseSetupInfo(raw: unknown): SetupInfo | null {
  if (!isRecord(raw)) return null;
  const { address, productName } = raw;
  const imap = parseEndpoint(raw.imap);
  const smtp = parseEndpoint(raw.smtp);
  if (typeof address !== 'string' || !address || typeof productName !== 'string' || !imap || !smtp) return null;
  const firstLogin = isRecord(raw.firstLogin) ? raw.firstLogin : {};
  const testMail = isRecord(firstLogin.testMail) ? firstLogin.testMail : {};
  const appPasswords = isRecord(raw.appPasswords) ? raw.appPasswords : {};
  const max = appPasswords.max;
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1) return null;
  return {
    address,
    productName,
    imap,
    smtp,
    caldavUrl: parseDavUrl(raw.caldav),
    carddavUrl: parseDavUrl(raw.carddav),
    autoconfig: raw.autoconfig === true,
    firstLoginShow: firstLogin.show === true,
    testMailStatus: typeof testMail.status === 'string' ? testMail.status : null,
    appPasswordMax: max,
  };
}

/** GET app-passwords body (`{appPasswords: [...]}` or a bare array) -> entries; secrets are never read. */
export function parseAppPasswordList(raw: unknown): AppPasswordEntry[] | null {
  const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.appPasswords) ? raw.appPasswords : null;
  if (!list) return null;
  const entries: AppPasswordEntry[] = [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id) return null;
    entries.push({
      id: item.id,
      label: typeof item.label === 'string' ? item.label : '',
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Browser calls
// ---------------------------------------------------------------------------

export interface SetupResult {
  ok: boolean;
  status: number;
  /** Parsed JSON body, null when there was none or it was not JSON. */
  data: unknown;
  /** The `error` code of an error body, null otherwise. */
  error: string | null;
}

async function readResult(response: Response): Promise<SetupResult> {
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  const error = !response.ok && isRecord(data) && typeof data.error === 'string' ? data.error : null;
  return { ok: response.ok, status: response.status, data, error };
}

let renewal: Promise<boolean> | null = null;

/**
 * Asks the upstream token route for a fresh access token (it sets the
 * access-token cookie the proxy reads). Calls made at the same time share one.
 */
function renewAccessToken(): Promise<boolean> {
  if (!renewal) {
    renewal = fetch(withBasePath('/api/auth/token?slot=0&force=true'), { method: 'PUT', credentials: 'same-origin', cache: 'no-store' })
      .then((response) => response.ok, () => false)
      .finally(() => {
        renewal = null;
      });
  }
  return renewal;
}

/**
 * One call through the fork's setup proxy. A 401 (no access token, or the
 * control plane refused it) renews the token once and repeats the call; a 401
 * means nothing was done, so repeating a POST is safe. Network failure: status 0.
 */
export async function setupCall(method: Method, path: string, body?: unknown): Promise<SetupResult> {
  const send = async (): Promise<SetupResult> => {
    try {
      const response = await fetch(withBasePath(`${SETUP_PROXY_PATH}/${path}`), {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      return await readResult(response);
    } catch {
      return { ok: false, status: 0, data: null, error: 'network' };
    }
  };
  const first = await send();
  if (first.status !== 401) return first;
  if (!(await renewAccessToken())) return first;
  return send();
}
