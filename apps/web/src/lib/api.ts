import { getSupabase } from './supabase/client';

/** A failed call to one of this app's API routes. `code` is stable; `message` is for people. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Calls an API route as the signed-in user. */
export async function callApi<T>(
  path: string,
  { method = 'POST', body }: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {}
): Promise<T> {
  const { data } = await getSupabase().auth.getSession();
  if (!data.session) {
    throw new ApiError('Your session has expired. Please sign in again.', 401, 'UNAUTHENTICATED');
  }
  const response = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${data.session.access_token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload === null) {
    throw new ApiError(
      payload?.error ?? `Request failed (${response.status}).`,
      response.status,
      payload?.code ?? 'ERROR',
      payload?.details
    );
  }
  return payload as T;
}
