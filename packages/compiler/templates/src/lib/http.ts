import { Prisma } from '@prisma/client';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { RequestError } from './contract';

const conflict = () => new RequestError(409, 'CONFLICT', 'Another row already has this value.');
const brokenLink = () =>
  new RequestError(409, 'FOREIGN_KEY', 'This row is linked to one that does not exist, or is still in use.');
const invalid = () => new RequestError(400, 'INVALID_FIELDS', 'Some columns are missing or invalid.');

/** What Prisma's error codes mean for the caller. */
const PRISMA_ERRORS: Record<string, () => RequestError> = {
  P2000: invalid,
  P2002: conflict,
  P2003: brokenLink,
  P2006: invalid,
  P2007: invalid,
  P2011: invalid,
  P2014: brokenLink,
  P2020: invalid,
  P2025: () => new RequestError(404, 'NOT_FOUND', 'No row has this key.'),
};

/** The same for PostgreSQL's own codes, which arrive when Prisma has no code for an error. */
const POSTGRES_ERRORS: Record<string, () => RequestError> = {
  '23001': brokenLink, // RESTRICT, since PostgreSQL 18
  '23502': invalid,
  '23503': brokenLink,
  '23505': conflict,
  '23514': invalid,
  P0001: () => new RequestError(400, 'REJECTED', 'A database rule rejected this change.'), // RAISE EXCEPTION
};

function postgresCode(error: Error): string | undefined {
  const cause = error.cause as { originalCode?: unknown } | undefined;
  return typeof cause?.originalCode === 'string' ? cause.originalCode : undefined;
}

/** Errors that the caller caused, as HTTP answers. Anything else is our fault. */
export function toRequestError(error: unknown): RequestError | null {
  if (error instanceof RequestError) return error;
  if (!(error instanceof Error)) return null;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const adapterError = error.meta?.driverAdapterError;
    const code = adapterError instanceof Error ? postgresCode(adapterError) : undefined;
    return (PRISMA_ERRORS[error.code] ?? POSTGRES_ERRORS[code ?? ''])?.() ?? null;
  }
  const code = postgresCode(error);
  if (code) return POSTGRES_ERRORS[code]?.() ?? null;
  // Errors from the JSON body parser: malformed, or over the size limit.
  if ('status' in error && 'type' in error) {
    return error.status === 413
      ? new RequestError(413, 'TOO_LARGE', 'The request body is too large.')
      : new RequestError(400, 'INVALID_BODY', 'The request body is not valid JSON.');
  }
  return null;
}

export const handleMissingRoute: RequestHandler = (req) => {
  throw new RequestError(404, 'NOT_FOUND', `There is no ${req.method} ${req.path}.`);
};

/** The last stop for every error. Details of unexpected ones go to the log, not the caller. */
export const handleErrors: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) return next(error);
  const known = toRequestError(error);
  if (!known) console.error(`${req.method} ${req.path} failed:`, error);
  res.status(known?.status ?? 500).json({
    error: {
      code: known?.code ?? 'INTERNAL',
      message: known?.message ?? 'Something went wrong.',
      details: known?.issues ?? [],
    },
  });
};
