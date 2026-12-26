import { HttpError } from '../http';

const API = 'https://api.github.com';
const TIMEOUT_MS = 20_000;

export class GitHubError extends HttpError {
  constructor(
    /** What GitHub answered, which decides what the caller does next. */
    readonly githubStatus: number,
    message: string,
    code = 'GITHUB_ERROR'
  ) {
    super(githubStatus === 401 ? 400 : githubStatus < 500 ? 422 : 502, message, code);
  }
}

export interface GitHub {
  <T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown): Promise<T>;
}

/** Calls GitHub as the token's owner. Anything but success throws, so no step runs on a failed one. */
export function createGitHub(token: string, fetchFn: typeof fetch = fetch): GitHub {
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let response: Response;
    try {
      response = await fetchFn(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GitHubError(503, 'GitHub did not answer. Please try again.');
    }
    const payload = await response.json().catch(() => null);
    if (response.ok) return payload as T;

    if (response.status === 401) {
      throw new GitHubError(401, 'GitHub rejected this token. Reconnect GitHub or use another token.', 'GITHUB_TOKEN');
    }
    if (response.headers.get('x-ratelimit-remaining') === '0' || response.status === 429) {
      throw new GitHubError(429, 'GitHub is limiting requests from this account. Try again later.', 'GITHUB_LIMIT');
    }
    const reason = [payload?.message, ...(payload?.errors ?? []).map((e: { message?: string }) => e?.message)]
      .filter((part) => typeof part === 'string')
      .join(' ')
      .slice(0, 300);
    throw new GitHubError(response.status, `GitHub refused: ${reason || `status ${response.status}`}`);
  };
}

/** The result of a lookup, or null when GitHub says there is no such thing. */
export async function orNull<T>(lookup: Promise<T>, missing = [404]): Promise<T | null> {
  try {
    return await lookup;
  } catch (error) {
    if (error instanceof GitHubError && missing.includes(error.githubStatus)) return null;
    throw error;
  }
}
