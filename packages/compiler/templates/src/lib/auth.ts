import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { RequestError } from './contract';

export interface Caller {
  /** The `sub` of the token: the ID of the signed-in user. */
  id: string;
  /** True when the token has `"role": "admin"`. */
  isAdmin: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      caller?: Caller;
    }
  }
}

/** Reads the bearer token. A request without one continues signed out; a bad one is refused. */
export function authenticate(secret: string): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    if (header === undefined) return next();
    const token = /^Bearer (\S+)$/i.exec(header)?.[1];
    try {
      const claims = jwt.verify(token ?? '', secret, { algorithms: ['HS256'] });
      if (typeof claims === 'string' || !claims.sub) throw new Error('no subject');
      req.caller = { id: claims.sub, isAdmin: claims.role === 'admin' };
    } catch {
      throw new RequestError(401, 'UNAUTHENTICATED', 'The access token is invalid or has expired.');
    }
    next();
  };
}

export const requireCaller: RequestHandler = (req, _res, next) => {
  if (!req.caller) throw new RequestError(401, 'UNAUTHENTICATED', 'Sign in to use this endpoint.');
  next();
};
