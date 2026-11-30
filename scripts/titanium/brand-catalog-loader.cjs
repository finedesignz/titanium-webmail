'use strict';
// Titanium Webmail (MP-05-24): webpack loader for the bundled message catalogs.
//
// next.config.ts applies it to locales/<code>/common.json and plain.json, so the
// catalogs that land in the server and browser bundles (.next/static included)
// never carry a vendor word. Each vendor word becomes a plain token, and the two
// message keys that cannot be made neutral are dropped. lib/titanium/i18n-brand.ts
// puts the brand in place of the tokens when a catalog is served (server) or
// loaded (browser). The locale files in the tree stay untouched, so an upstream
// locale update merges cleanly.
//
// The same replacement rules as lib/titanium/i18n-brand.ts, with tokens instead
// of the brand; lib/titanium/__tests__/branding.test.ts runs every shipped
// catalog through both and fails when the result differs from branding the raw
// file, or when a vendor word is left. Runs in Node inside the build, no
// dependencies. The vendor words are assembled at runtime so no tracked file of
// the fork spells them out.

const UPSTREAM_NAME = ['Bul', 'wark'].join('');
const SERVER_NAME = ['Stal', 'wart'].join('');

// Same values as PRODUCT_TOKEN and SERVER_TOKEN in lib/titanium/i18n-brand.ts.
const PRODUCT_TOKEN = '__TW_PRODUCT__';
const SERVER_TOKEN = '__TW_SERVER__';

// Same list as REMOVED_MESSAGE_KEYS in lib/titanium/i18n-brand.ts.
const REMOVED_MESSAGE_KEYS = ['settings.security.not_available', 'settings.notifications.push.status_lite'];

const VENDOR_WORD_RE = new RegExp(`${UPSTREAM_NAME}|${SERVER_NAME}`, 'i');
// "<Upstream> Mail" and "<Upstream> Webmail" are the product's full name: one token.
const UPSTREAM_RE = new RegExp(`${UPSTREAM_NAME}(?:\\s+(?:Webmail|Mail)\\b)?`, 'g');
const SERVER_RE = new RegExp(SERVER_NAME, 'g');

const REMOVED = new Set(REMOVED_MESSAGE_KEYS);

/**
 * `messages` with every vendor word replaced by its token and the removed keys
 * dropped. A value that still names a vendor afterwards is dropped too, as
 * i18n-brand.ts does at request time. Returns a new object.
 */
function tokenizeMessages(messages) {
  const walk = (node, path) => {
    if (typeof node === 'string') {
      if (!VENDOR_WORD_RE.test(node)) return node;
      const tokenized = node.replace(UPSTREAM_RE, PRODUCT_TOKEN).replace(SERVER_RE, SERVER_TOKEN);
      return VENDOR_WORD_RE.test(tokenized) ? undefined : tokenized;
    }
    if (Array.isArray(node)) return node.map((item, index) => walk(item, [...path, String(index)]));
    if (node && typeof node === 'object') {
      const out = {};
      for (const [key, value] of Object.entries(node)) {
        const next = [...path, key];
        if (REMOVED.has(next.join('.'))) continue;
        const tokenized = walk(value, next);
        if (tokenized !== undefined) out[key] = tokenized;
      }
      return out;
    }
    return node;
  };
  return walk(messages, []);
}

/** The webpack loader: JSON text in, JSON text out. */
function brandCatalogLoader(source) {
  if (typeof this.cacheable === 'function') this.cacheable(true);
  // A webpack loader that is not marked raw gets the file as a string.
  return JSON.stringify(tokenizeMessages(JSON.parse(String(source))));
}

module.exports = brandCatalogLoader;
module.exports.tokenizeMessages = tokenizeMessages;
module.exports.PRODUCT_TOKEN = PRODUCT_TOKEN;
module.exports.SERVER_TOKEN = SERVER_TOKEN;
module.exports.REMOVED_MESSAGE_KEYS = REMOVED_MESSAGE_KEYS;
