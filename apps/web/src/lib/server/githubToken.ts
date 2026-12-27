import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export const GITHUB_COOKIE = 'archeon_github';
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export interface GitHubConnection {
  token: string;
  username: string | null;
}

export const githubCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/api/v1',
  maxAge: MAX_AGE_SECONDS,
} as const;

export function isTokenStorageConfigured(): boolean {
  return (process.env.GITHUB_TOKEN_SECRET ?? '').length >= 32;
}

function key(): Buffer {
  const secret = process.env.GITHUB_TOKEN_SECRET ?? '';
  if (secret.length < 32) throw new Error('GITHUB_TOKEN_SECRET must be at least 32 characters.');
  return Buffer.from(hkdfSync('sha256', secret, '', 'archeon/github-token/v1', 32));
}

/** Encrypts the connection. It is bound to `userId`, so it is useless in anyone else's session. */
export function sealConnection(connection: GitHubConnection, userId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(userId));
  const payload = JSON.stringify({ ...connection, exp: Date.now() + MAX_AGE_SECONDS * 1000 });
  const body = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

/** Returns null for a cookie that is missing, expired, tampered with, or issued to another user. */
export function openConnection(sealed: string | undefined, userId: string): GitHubConnection | null {
  if (!sealed || !isTokenStorageConfigured()) return null;
  try {
    const raw = Buffer.from(sealed, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(userId));
    decipher.setAuthTag(raw.subarray(12, 28));
    const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    const { token, username, exp } = JSON.parse(text);
    return typeof token === 'string' && exp > Date.now() ? { token, username: username ?? null } : null;
  } catch {
    return null;
  }
}
