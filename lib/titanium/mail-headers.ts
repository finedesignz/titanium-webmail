/**
 * Titanium Webmail: no software name in outgoing mail.
 *
 * The composer sets no X-Mailer or User-Agent of its own, and the mail server
 * adds none. A plugin or a later upstream change could add one that names the
 * client, so the JMAP create object of a message is passed through here before
 * it is sent: any X-Mailer or User-Agent header property is removed.
 */

const SOFTWARE_HEADER_RE = /^header:(?:x-mailer|user-agent)(?::|$)/i;

/** `create` without any `header:X-Mailer...` or `header:User-Agent...` property (same object, returned for chaining). */
export function stripSoftwareHeaders<T extends Record<string, unknown>>(create: T): T {
  for (const key of Object.keys(create)) {
    if (SOFTWARE_HEADER_RE.test(key)) delete create[key];
  }
  return create;
}
