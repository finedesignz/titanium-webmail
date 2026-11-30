/**
 * Titanium Webmail: vendor words in UI messages.
 *
 * The locale files are upstream's and stay untouched, so an upstream locale
 * update merges cleanly. Every catalog is branded when it is served: the
 * upstream product name becomes the resolved brand's productName, the mail
 * server's name becomes a neutral term, and the few values that cannot be made
 * neutral by name replacement are removed (REMOVED_MESSAGE_KEYS, listed in
 * TITANIUM.md). Pure and client-safe: no server imports.
 *
 * The vendor words are assembled at runtime so that no tracked file of the
 * fork spells them out and the vendor guard (scripts/titanium/vendor-guard.mjs)
 * is not tripped by its own source.
 *
 * What the build ships (MP-05-24): a webpack loader (scripts/titanium/brand-catalog-loader.cjs)
 * rewrites every bundled catalog so it carries PRODUCT_TOKEN and SERVER_TOKEN
 * where a vendor word stood, and without REMOVED_MESSAGE_KEYS. The static
 * output therefore has no vendor word; brandString puts the brand in place of
 * the tokens (and still replaces a vendor word, for a catalog that did not
 * come through the loader, such as a unit test's).
 */

type Messages = Record<string, unknown>;

// Decoded at run time (not joined from pieces, which a minifier folds back into a
// literal): this module is in the browser bundle, and no file served to a visitor
// may spell a vendor word out (MP-05-24).
const UPSTREAM_NAME = atob('QnVsd2Fyaw==');
const SERVER_NAME = atob('U3RhbHdhcnQ=');

/**
 * What the build-time loader writes where the upstream product name stood
 * (with a trailing "Mail" or "Webmail") and where the mail server's name
 * stood. Plain ASCII with no ICU or HTML syntax, so a catalog parser keeps
 * them as they are. scripts/titanium/brand-catalog-loader.cjs has the same two
 * values; branding.test.ts fails when they differ.
 */
export const PRODUCT_TOKEN = '__TW_PRODUCT__';
export const SERVER_TOKEN = '__TW_SERVER__';

/** The vendor words, lowercase. */
export const VENDOR_WORDS: readonly string[] = [UPSTREAM_NAME.toLowerCase(), SERVER_NAME.toLowerCase()];

/** Matches any vendor word, any case. Not global: safe for repeated `test` calls. */
export const VENDOR_WORD_RE = new RegExp(VENDOR_WORDS.join('|'), 'i');

// "<Upstream> Mail" and "<Upstream> Webmail" are the product's full name; the
// replacement is the brand's whole productName, so the word after is consumed.
const UPSTREAM_RE = new RegExp(`${UPSTREAM_NAME}(?:\\s+(?:Webmail|Mail)\\b)?`, 'g');
// The server's name, or the token the loader left for it.
const SERVER_RE = new RegExp(`${SERVER_NAME}|${SERVER_TOKEN}`, 'g');
const PRODUCT_TOKEN_RE = new RegExp(PRODUCT_TOKEN, 'g');
const SENTENCE_START_RE = /(?:^|[.!?]\s+|["“(]\s*)$/;

/**
 * Message keys (dot paths, the same in every locale) removed from every
 * catalog. Each one still names a vendor after replacement, or describes an
 * upstream-only feature. Mirrored in TITANIUM.md.
 */
export const REMOVED_MESSAGE_KEYS: readonly string[] = [
  // Links to the upstream docs site.
  'settings.security.not_available',
  // Describes the upstream static edition, which this fork does not ship.
  'settings.notifications.push.status_lite',
];

const REMOVED = new Set<string>(REMOVED_MESSAGE_KEYS);

/** Neutral name used only when no brand is known; never a vendor word. */
export const NEUTRAL_PRODUCT_NAME = 'Webmail';

/**
 * `name` made safe to sit inside an ICU message: apostrophes doubled, braces,
 * angle brackets and the plural `#` quoted. A name such as "Acme {Mail}" then
 * renders as typed instead of breaking the message.
 */
export function icuSafe(name: string): string {
  return name.replace(/'/g, "''").replace(/[{}<>#]/g, (ch) => `'${ch}'`);
}

/** The neutral term for the mail server in `locale` (English wording only exists for English). */
function serverTerm(locale: string, name: string): string {
  return locale === 'en' ? 'the mail server' : name;
}

function brandString(value: string, name: string, locale: string): string {
  if (!VENDOR_WORD_RE.test(value) && !value.includes(PRODUCT_TOKEN) && !value.includes(SERVER_TOKEN)) return value;
  // next-intl only parses a message that has a placeholder or a tag; a plain
  // message is shown as stored, so quoting would show the quote characters.
  const text = /[{<]/.test(value) ? icuSafe(name) : name;
  return value
    .replace(UPSTREAM_RE, () => text)
    .replace(PRODUCT_TOKEN_RE, () => text)
    .replace(SERVER_RE, (_match, offset: number, whole: string) => {
      const term = serverTerm(locale, text);
      if (!SENTENCE_START_RE.test(whole.slice(0, offset))) return term;
      return term.charAt(0).toUpperCase() + term.slice(1);
    });
}

export interface BrandReport {
  messages: Messages;
  /** Key paths whose value still names a vendor after replacement; they are dropped from `messages`. */
  residual: string[];
}

/**
 * `messages` with the vendor words replaced and REMOVED_MESSAGE_KEYS dropped.
 * Placeholders ({count}), plural and select forms and rich-text tags are not
 * touched: only the vendor words inside the text are replaced. Returns a new
 * object; the input is not modified.
 */
export function brandMessagesReport(messages: Messages, productName: string, locale = 'en'): BrandReport {
  const name = productName.trim() || NEUTRAL_PRODUCT_NAME;
  const residual: string[] = [];

  const walk = (node: unknown, path: string[]): unknown => {
    if (typeof node === 'string') {
      const branded = brandString(node, name, locale);
      if (VENDOR_WORD_RE.test(branded)) {
        residual.push(path.join('.'));
        return undefined;
      }
      return branded;
    }
    if (Array.isArray(node)) return node.map((item, index) => walk(item, [...path, String(index)]));
    if (node && typeof node === 'object') {
      const out: Messages = {};
      for (const [key, value] of Object.entries(node as Messages)) {
        const next = [...path, key];
        if (REMOVED.has(next.join('.'))) continue;
        const branded = walk(value, next);
        if (branded !== undefined) out[key] = branded;
      }
      return out;
    }
    return node;
  };

  return { messages: walk(messages, []) as Messages, residual };
}

/** `messages` branded with `productName`; see brandMessagesReport. */
export function brandMessages(messages: Messages, productName: string, locale = 'en'): Messages {
  return brandMessagesReport(messages, productName, locale).messages;
}

/** Key paths of `messages` whose string value contains a vendor word. */
export function findVendorWords(messages: unknown, path: string[] = []): string[] {
  if (typeof messages === 'string') return VENDOR_WORD_RE.test(messages) ? [path.join('.')] : [];
  if (Array.isArray(messages)) return messages.flatMap((item, index) => findVendorWords(item, [...path, String(index)]));
  if (messages && typeof messages === 'object') {
    return Object.entries(messages as Messages).flatMap(([key, value]) => findVendorWords(value, [...path, key]));
  }
  return [];
}

/**
 * The brand's product name as the browser sees it: the server writes it into
 * <meta name="application-name"> on every page (layout metadata). Used for
 * catalogs the browser loads itself (language switch, rest of a first-screen
 * catalog). Neutral name when the tag is absent.
 */
export function clientProductName(): string {
  if (typeof document === 'undefined') return NEUTRAL_PRODUCT_NAME;
  const tag = document.querySelector('meta[name="application-name"]');
  return tag?.getAttribute('content')?.trim() || NEUTRAL_PRODUCT_NAME;
}

/** A catalog loaded in the browser, branded with the page's product name. */
export function brandClientMessages(messages: Messages, locale: string): Messages {
  return brandMessages(messages, clientProductName(), locale);
}
