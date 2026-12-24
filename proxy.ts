import { NextResponse } from 'next/server';

// The dev server's scripts and styles keep their names when the code changes, and Firefox runs its cached ones
// without asking when it restores a tab, so old code came back after a restart. So no browser may keep them.
// (Not in next.config.ts's headers: saving that file restarts the dev server.)
export function proxy() {
  const response = NextResponse.next();
  if (process.env.NODE_ENV === 'development') response.headers.set('Cache-Control', 'no-store');
  return response;
}

export const config = { matcher: '/_next/static/:path*' };
