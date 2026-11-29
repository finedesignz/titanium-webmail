import { NextResponse } from 'next/server';

/**
 * The one answer for a host that is not a webmail host, a path that is denied
 * and a resolver that cannot be reached: no brand, no fork UI, nothing that
 * tells those cases apart.
 */
export function neutralNotFound(): NextResponse {
  return new NextResponse('Not Found', {
    status: 404,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
    },
  });
}
