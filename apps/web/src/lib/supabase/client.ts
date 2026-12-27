import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL, assertSupabaseEnv } from './env';

let client: SupabaseClient | undefined;

/** The one browser client. Every component shares it, so its identity is stable across renders. */
export function getSupabase(): SupabaseClient {
  if (!client) {
    assertSupabaseEnv();
    client = createBrowserClient(SUPABASE_URL, SUPABASE_KEY);
  }
  return client;
}
