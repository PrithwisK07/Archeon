import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { isEditableFile } from '@zero-dollar/compiler';
import { CanonicalIRSchema, validateIR } from '@zero-dollar/ir-core';
import { requireUser } from '../../../../../lib/server/auth';
import { assertFilesParse } from '../../../../../lib/server/checkCode';
import { createGitHub } from '../../../../../lib/server/github/client';
import { exportToGitHub } from '../../../../../lib/server/github/exportProject';
import { GITHUB_COOKIE, openConnection } from '../../../../../lib/server/githubToken';
import { HttpError, errorResponse, parseBody } from '../../../../../lib/server/http';

export const maxDuration = 60;

const MAX_BYTES = 8 * 1024 * 1024;

const BodySchema = z.strictObject({
  projectId: z.uuid(),
  projectName: z.string().trim().min(1).max(200),
  repoName: z
    .string()
    .trim()
    .regex(/^(?!\.+$)[A-Za-z0-9._-]{1,100}$/, 'Repository names use letters, numbers, dots, dashes and underscores.')
    .refine((name) => !name.endsWith('.git'), 'Repository names cannot end in .git.'),
  isPrivate: z.boolean().default(true),
  ir: CanonicalIRSchema,
  customFiles: z.record(z.string().refine(isEditableFile, 'This file cannot be edited.'), z.string().max(500_000)),
  token: z.string().trim().regex(/^[\x21-\x7e]{1,500}$/, 'That is not a GitHub token.').optional(),
  commitMessage: z.string().trim().max(2000).optional(),
  replaceContents: z.boolean().default(false),
});

/** Generates the project here, from a checked design, and pushes it as one commit. */
export async function POST(req: NextRequest) {
  try {
    const { user } = await requireUser(req);
    const { token, ...request } = await parseBody(req, BodySchema, MAX_BYTES);

    const githubToken = token || openConnection(req.cookies.get(GITHUB_COOKIE)?.value, user.id)?.token;
    if (!githubToken) {
      throw new HttpError(400, 'Connect GitHub or enter a personal access token first.', 'GITHUB_TOKEN');
    }
    const issues = validateIR(request.ir);
    if (issues.length > 0) {
      throw new HttpError(
        422,
        `Fix the design before exporting: ${issues.slice(0, 5).map((issue) => issue.message).join(' ')}`,
        'INVALID_DESIGN'
      );
    }
    assertFilesParse(request.customFiles);

    return NextResponse.json(await exportToGitHub(createGitHub(githubToken), request));
  } catch (error) {
    return errorResponse(error, 'export/github');
  }
}
