/**
 * Titanium Webmail: the AGPL-3.0 section 13 source offer.
 *
 * Every page carries a link to the source of exactly what is running:
 * SOURCE_CODE_URL + "/tree/" + GIT_COMMIT (the image build sets both). The link
 * is rendered on the server for every visitor, signed in or not, and is never
 * hidden. Env is read inside functions, never at module scope.
 */

/** Where the source of this fork lives; used when SOURCE_CODE_URL is not set. */
export const DEFAULT_SOURCE_CODE_URL = 'https://github.com/finedesignz/titanium-webmail';

type Env = Record<string, string | undefined>;

function baseUrl(env: Env): string {
  const raw = (env.SOURCE_CODE_URL ?? '').trim().replace(/\/+$/, '');
  if (!raw) return DEFAULT_SOURCE_CODE_URL;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? raw : DEFAULT_SOURCE_CODE_URL;
  } catch {
    return DEFAULT_SOURCE_CODE_URL;
  }
}

/**
 * The exact-source URL: SOURCE_CODE_URL/tree/GIT_COMMIT, or SOURCE_CODE_URL
 * alone while GIT_COMMIT is unset or not a commit hash (a local build). Never empty.
 */
export function sourceCodeHref(env: Env = process.env): string {
  const base = baseUrl(env);
  const commit = (env.GIT_COMMIT ?? '').trim();
  return /^[0-9a-f]{7,40}$/i.test(commit) ? `${base}/tree/${commit.toLowerCase()}` : base;
}

/** A file of the running source (LICENSE, NOTICE) at the running commit; main while GIT_COMMIT is not a commit hash. */
export function sourceFileHref(file: string, env: Env = process.env): string {
  const commit = (env.GIT_COMMIT ?? '').trim();
  const ref = /^[0-9a-f]{7,40}$/i.test(commit) ? commit.toLowerCase() : 'main';
  return `${baseUrl(env)}/blob/${ref}/${file}`;
}

/** The "Source" link. Server component: no client code, no state. */
export function SourceLink() {
  return (
    <a
      href={sourceCodeHref()}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="source-link"
      className="fixed bottom-0 end-0 z-[1] rounded-ss-md bg-background/80 px-2 py-0.5 text-[0.6875rem] leading-4 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring print:hidden"
    >
      Source
    </a>
  );
}
