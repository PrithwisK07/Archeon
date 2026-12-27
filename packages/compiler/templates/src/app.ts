import express, { type Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { registerExtensions } from './extensions';
import { apiRouter, endpointRouter } from './generated/routes';
import { authenticate, requireCaller } from './lib/auth';
import type { Config } from './lib/config';
import { handleErrors, handleMissingRoute } from './lib/http';
import { prisma } from './lib/prisma';

export function createApp(config: Config): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(helmet());
  app.use(rateLimit({ windowMs: 60_000, limit: config.requestsPerMinute, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok' });
  });

  app.use(authenticate(config.jwtSecret));
  registerExtensions(app);
  app.use(endpointRouter);
  app.use('/v1', requireCaller, apiRouter);

  app.use(handleMissingRoute);
  app.use(handleErrors);
  return app;
}
