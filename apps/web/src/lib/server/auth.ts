import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL, assertSupabaseEnv } from '../supabase/env';
import { HttpError } from './http';

export interface Caller {
  user: User;
  /** Runs queries as the caller, so row-level security applies. */
  supabase: SupabaseClient;
}

/** Verifies the bearer token with Supabase. API routes must call this before doing anything else. */
export async function requireUser(req: Request): Promise<Caller> {
  const match = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '');
  if (!match) throw new HttpError(401, 'Please sign in to continue.', 'UNAUTHENTICATED');

  assertSupabaseEnv();
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${match[1]}` } },
  });
  const { data, error } = await supabase.auth.getUser(match[1]);
  if (error || !data.user) {
    throw new HttpError(401, 'Your session is no longer valid. Please sign in again.', 'UNAUTHENTICATED');
  }
  return { user: data.user, supabase };
}
