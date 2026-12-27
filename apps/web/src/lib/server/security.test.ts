import { beforeEach, describe, expect, it } from 'vitest';
import { openConnection, sealConnection } from './githubToken';
import { HttpError, errorResponse, readJson } from './http';
import { safeNextPath } from '../safePath';

describe('safeNextPath', () => {
  it.each(['/dashboard', '/editor/123?tab=code#top'])('keeps %s', (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([null, '', '@evil.example', '.evil.example', '//evil.example', '/\\evil.example',
    '/.//evil.example', '/x/..//evil.example', 'https://evil.example', '/\t/evil.example',
  ])('refuses %j', (path) => {
    const result = safeNextPath(path);
    expect(result).toBe('/dashboard');
    expect(new URL(result, 'https://archeon.app').host).toBe('archeon.app');
  });
});

describe('GitHub token cookie', () => {
  const connection = { token: 'gho_secret', username: 'alice' };
  beforeEach(() => {
    process.env.GITHUB_TOKEN_SECRET = 'a'.repeat(32);
  });

  it('round-trips for the same user and hides the token', () => {
    const sealed = sealConnection(connection, 'alice');
    expect(sealed).not.toContain('gho_secret');
    expect(openConnection(sealed, 'alice')).toEqual(connection);
  });

  it('is useless to another user, after tampering, or after the secret changes', () => {
    const sealed = sealConnection(connection, 'alice');
    expect(openConnection(sealed, 'bob')).toBeNull();
    expect(openConnection(`${sealed.slice(0, -2)}AA`, 'alice')).toBeNull();
    process.env.GITHUB_TOKEN_SECRET = 'b'.repeat(32);
    expect(openConnection(sealed, 'alice')).toBeNull();
  });

  it('refuses to store tokens with a missing or short secret', () => {
    process.env.GITHUB_TOKEN_SECRET = 'short';
    expect(() => sealConnection(connection, 'alice')).toThrow(/32 characters/);
  });
});

describe('API errors', () => {
  it('hides internal messages but keeps intended ones', async () => {
    const internal = errorResponse(new Error('password=hunter2'), 'test');
    expect(internal.status).toBe(500);
    expect(await internal.text()).not.toContain('hunter2');
    expect(errorResponse(new HttpError(409, 'Taken'), 'test').status).toBe(409);
  });

  it('rejects bodies that are too large even without a content-length', async () => {
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(`"${'x'.repeat(5000)}"`));
        c.close();
      },
    });
    const req = new Request('http://x', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    await expect(readJson(req, 1000)).rejects.toMatchObject({ status: 413 });
  });
});
