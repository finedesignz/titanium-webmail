/**
 * Whether this deployment takes passwords at all. With OAUTH_ONLY (and no
 * password fallback link) the identity provider is the only way in, so every
 * route that turns a password or a Basic credential into a session refuses
 * it, not just the sign-in form (GHSA-pgpj-r2xr-985r). Call after
 * configManager.ensureLoaded().
 */
export function passwordSignInDisabled(): boolean {
  // Titanium: no mailbox password exists, so the identity provider is always
  // the only way in, whatever the admin settings say.
  return true;
}

/** Whether an Authorization header carries a password (HTTP Basic). */
export function isBasicAuthHeader(authHeader: string): boolean {
  return /^basic\s/i.test(authHeader.trim());
}
