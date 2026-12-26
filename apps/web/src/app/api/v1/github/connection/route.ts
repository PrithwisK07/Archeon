import { NextResponse, type NextRequest } from 'next/server';
import { requireUser } from '../../../../../lib/server/auth';
import { errorResponse } from '../../../../../lib/server/http';
import {
  GITHUB_COOKIE,
  githubCookieOptions,
  isTokenStorageConfigured,
  openConnection,
} from '../../../../../lib/server/githubToken';

/** Tells the browser whether GitHub is connected. The token itself never leaves the server. */
export async function GET(req: NextRequest) {
  try {
    const { user } = await requireUser(req);
    const connection = openConnection(req.cookies.get(GITHUB_COOKIE)?.value, user.id);
    return NextResponse.json({
      available: isTokenStorageConfigured(),
      connected: connection !== null,
      username: connection?.username ?? null,
    });
  } catch (error) {
    return errorResponse(error, 'github/connection');
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await requireUser(req);
    const response = NextResponse.json({ connected: false });
    response.cookies.set(GITHUB_COOKIE, '', { ...githubCookieOptions, maxAge: 0 });
    return response;
  } catch (error) {
    return errorResponse(error, 'github/connection');
  }
}
