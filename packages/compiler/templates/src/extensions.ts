import type { Express } from 'express';

/**
 * Your own middleware and routes. You can edit this file.
 *
 * This runs before the generated routes. Routes added here are public unless you add
 * `requireCaller` from './lib/auth':
 *
 *   app.get('/me', requireCaller, (req, res) => res.json({ id: req.caller!.id }));
 */
export function registerExtensions(app: Express): void {
  void app;
}
