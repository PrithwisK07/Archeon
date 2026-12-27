/**
 * Supabase counts every live message once for the sender and once for each receiver, against
 * one limit for the whole Supabase project: 100 a second on the free plan. Above it, clients
 * are disconnected. So the more people move at once, the less often each of them sends.
 */
const LIMIT = Number(process.env.NEXT_PUBLIC_REALTIME_MESSAGES_PER_SECOND) || 100;
/** The rest is for edits, presence and other projects. */
const SHARE = 0.6;
const FASTEST_MS = 33;

export const sendInterval = (people: number, moving: number, limit = LIMIT): number =>
  Math.max(FASTEST_MS, Math.ceil((1000 * people * Math.max(1, moving)) / (limit * SHARE)));

export interface Throttled<T> {
  send: (value: T) => void;
  cancel: () => void;
}

/** Sends the first value at once and then the latest one per interval, always including the last. */
export function throttle<T>(send: (value: T) => void, interval: () => number): Throttled<T> {
  let waiting: { value: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = -Infinity;
  const flush = () => {
    timer = null;
    if (!waiting) return;
    const { value } = waiting;
    waiting = null;
    last = Date.now();
    send(value);
  };
  return {
    send(value) {
      waiting = { value };
      timer ??= setTimeout(flush, Math.max(0, last + interval() - Date.now()));
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = waiting = null;
    },
  };
}
