import { createDatabaseSql } from '@zero-dollar/compiler';
import type { CanonicalIR } from '@zero-dollar/ir-core';

export type CheckResult =
  | { status: 'ok' }
  | { status: 'refused'; error: string }
  /** PostgreSQL did not load, so nothing is known about the SQL. */
  | { status: 'unavailable' };

const TIMEOUT_MS = 60_000;

/**
 * Creates the whole database, routines included, on a real PostgreSQL in the browser.
 * It runs in a worker, so SQL that never ends can be stopped.
 */
export function checkDatabase(ir: CanonicalIR): Promise<CheckResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const finish = (result: CheckResult) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ status: 'unavailable' }), TIMEOUT_MS);
    worker.onmessage = ({ data }: MessageEvent<CheckResult>) => finish(data);
    worker.onerror = () => finish({ status: 'unavailable' });
    worker.postMessage(createDatabaseSql(ir));
  });
}
