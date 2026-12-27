import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendInterval, throttle } from './messageBudget';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it.each([2, 3, 5, 10])('stays under the free limit when all of %i people move at once', (people) => {
  let messages = 0;
  const cursors = Array.from({ length: people }, () =>
    // Each message counts for its sender and for everyone who gets it.
    throttle<number>(() => (messages += people), () => sendInterval(people, people, 100))
  );
  for (let ms = 0; ms < 10_000; ms += 16) {
    cursors.forEach((cursor) => cursor.send(ms));
    vi.advanceTimersByTime(16);
  }
  expect(messages / 10).toBeLessThan(75);
  expect(messages / 10).toBeGreaterThan(30);
});

it('is smooth when one of two people moves', () => {
  expect(sendInterval(2, 1, 100)).toBeLessThanOrEqual(35);
});

it('always sends the last position', () => {
  const sent: number[] = [];
  const cursor = throttle<number>((x) => sent.push(x), () => 100);
  for (let x = 1; x <= 7; x++) {
    cursor.send(x);
    vi.advanceTimersByTime(20);
  }
  vi.advanceTimersByTime(500);
  expect(sent.at(0)).toBe(1);
  expect(sent.at(-1)).toBe(7);
  cursor.send(8);
  cursor.cancel();
  vi.advanceTimersByTime(500);
  expect(sent.at(-1)).toBe(7);
});
