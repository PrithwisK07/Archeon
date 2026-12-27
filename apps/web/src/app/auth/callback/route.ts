import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { SUPABASE_KEY, SUPABASE_URL } from '../../../lib/supabase/env';
import { safeNextPath } from '../../../lib/server/safePath';
import {
  GITHUB_COOKIE,
  githubCookieOptions,
  isTokenStorageConfigured,
  sealConnection,
} from '../../../lib/server/githubToken';

export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get('code');
  if (!code) return NextResponse.redirect(new URL('/login', origin));

  // Buffer cookie writes: the first write below contains the GitHub token, and only
  // the final state may reach the browser.
  const jar = new Map(request.cookies.getAll().map(({ name, value }) => [name, value]));
  const writes = new Map<string, { value: string; options: CookieOptions }>();

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) =>
        cookies.forEach(({ name, value, options }) => {
          if (value) jar.set(name, value);
          else jar.delete(name);
          writes.set(name, { value, options });
        }),
    },
  });

  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.session) return NextResponse.redirect(new URL('/login', origin));

  const { provider_token: providerToken, access_token, refresh_token, user } = data.session;

  // Re-saving the session from its two Supabase tokens drops provider_token from it.
  const { error: resaveError } = await supabase.auth.setSession({ access_token, refresh_token });
  if (resaveError) return NextResponse.redirect(new URL('/login', origin));

  // Earlier versions kept the token in user_metadata, which is copied into every access token.
  if (user.user_metadata?.github_token) {
    await supabase.auth.updateUser({ data: { github_token: null, github_username: null } });
    await supabase.auth.refreshSession();
  }

  const response = NextResponse.redirect(new URL(safeNextPath(searchParams.get('next')), origin));
  writes.forEach(({ value, options }, name) => response.cookies.set(name, value, options));

  if (providerToken && isTokenStorageConfigured()) {
    const username: string | null =
      user.user_metadata?.user_name ?? user.user_metadata?.preferred_username ?? null;
    response.cookies.set(
      GITHUB_COOKIE,
      sealConnection({ token: providerToken, username }, user.id),
      githubCookieOptions
    );
  }
  return response;
}
