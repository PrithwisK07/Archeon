import { PGlite } from '@electric-sql/pglite';

/** Runs one script on a new, empty PostgreSQL that lives only in this worker. */
self.onmessage = async ({ data: sql }: MessageEvent<string>) => {
  let db: PGlite | undefined;
  try {
    db = await PGlite.create();
  } catch {
    self.postMessage({ status: 'unavailable' });
    return;
  }
  try {
    await db.exec(sql);
    self.postMessage({ status: 'ok' });
  } catch (error) {
    const { message, detail, hint } = error as { message: string; detail?: string; hint?: string };
    self.postMessage({ status: 'refused', error: [message, detail, hint].filter(Boolean).join(' ') });
  }
};
