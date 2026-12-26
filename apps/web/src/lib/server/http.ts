import { NextResponse } from 'next/server';
import type { z } from 'zod';

/** An error whose message is safe to show to the caller. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string = 'ERROR',
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** Expected errors reach the caller as written. Anything else is logged and reported generically. */
export function errorResponse(error: unknown, label: string): NextResponse {
  if (error instanceof HttpError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      { status: error.status }
    );
  }
  console.error(`[${label}]`, error);
  return NextResponse.json(
    { error: 'Something went wrong on our side. Please try again.', code: 'INTERNAL' },
    { status: 500 }
  );
}

/** Reads a JSON body without ever buffering more than `maxBytes`. */
export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  const tooLarge = () =>
    new HttpError(413, `Request is too large (limit ${Math.round(maxBytes / 1024)} KB).`, 'TOO_LARGE');
  if (Number(req.headers.get('content-length') ?? 0) > maxBytes) throw tooLarge();
  if (!req.body) throw new HttpError(400, 'Request body is required.', 'BAD_REQUEST');

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.', 'BAD_REQUEST');
  }
}

/** Reads a JSON body and checks its shape. Unknown keys are the schema's decision. */
export async function parseBody<T extends z.ZodType>(req: Request, schema: T, maxBytes: number): Promise<z.output<T>> {
  const result = schema.safeParse(await readJson(req, maxBytes));
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  const where = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
  throw new HttpError(400, `${where}${issue.message}`, 'BAD_REQUEST');
}
