/**
 * The difference between two JSON documents. A patch is always applied to exactly the
 * document it was made from, so positions in lists and text are enough to say where.
 */
export type PatchStep =
  /** Sets the value at a path. */
  | { p: Path; v: unknown }
  /** Removes a key. */
  | { p: Path; d: 1 }
  /** Replaces `s[1]` list items from position `s[0]` with the rest of `s`. */
  | { p: Path; s: [number, number, ...unknown[]] }
  /** The same for characters of a text. */
  | { p: Path; t: [number, number, string] };
export type Patch = PatchStep[];
type Path = (string | number)[];

const SHORT_TEXT = 64;

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Compares as JSON does: a key set to `undefined` is the same as no key. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  for (const key in a) if (!sameJson(a[key], b[key])) return false;
  for (const key in b) if (a[key] === undefined && b[key] !== undefined) return false;
  return true;
}

/** How many items two sequences share at the start and at the end, without overlap. */
export function commonEnds(aLength: number, bLength: number, same: (i: number, j: number) => boolean) {
  const shortest = Math.min(aLength, bLength);
  let start = 0;
  while (start < shortest && same(start, start)) start++;
  let end = 0;
  while (end < shortest - start && same(aLength - 1 - end, bLength - 1 - end)) end++;
  return { start, end };
}

export function diff(before: unknown, after: unknown): Patch {
  const patch: Patch = [];
  walk(before, after, [], patch);
  return patch;
}

function walk(a: unknown, b: unknown, p: Path, patch: Patch): void {
  if (sameJson(a, b)) return;
  if (typeof a === 'string' && typeof b === 'string' && a.length > SHORT_TEXT) {
    const { start, end } = commonEnds(a.length, b.length, (i, j) => a[i] === b[j]);
    patch.push({ p, t: [start, a.length - start - end, b.slice(start, b.length - end)] });
  } else if (Array.isArray(a) && Array.isArray(b)) {
    const { start, end } = commonEnds(a.length, b.length, (i, j) => sameJson(a[i], b[j]));
    if (a.length === b.length) {
      for (let i = start; i < a.length - end; i++) walk(a[i], b[i], [...p, i], patch);
    } else {
      patch.push({ p, s: [start, a.length - start - end, ...b.slice(start, b.length - end)] });
    }
  } else if (isObject(a) && isObject(b)) {
    for (const key of Object.keys(a)) if (a[key] !== undefined && b[key] === undefined) patch.push({ p: [...p, key], d: 1 });
    for (const key of Object.keys(b)) if (b[key] !== undefined) walk(a[key], b[key], [...p, key], patch);
  } else {
    patch.push({ p, v: b });
  }
}

/** Returns a new document. Parts that did not change are shared with the old one. */
export const applyPatch = <T>(document: T, patch: Patch): T =>
  patch.reduce<unknown>((value, step) => applyAt(value, step, 0), document) as T;

function applyAt(value: unknown, step: PatchStep, depth: number): unknown {
  if (depth === step.p.length) {
    if ('v' in step) return step.v;
    if ('s' in step && Array.isArray(value)) {
      const [at, removed, ...items] = step.s;
      return [...value.slice(0, at), ...items, ...value.slice(at + removed)];
    }
    if ('t' in step && typeof value === 'string') {
      const [at, removed, text] = step.t;
      return value.slice(0, at) + text + value.slice(at + removed);
    }
    throw new Error('This patch belongs to another version of the document.');
  }
  const key = step.p[depth];
  const isLast = depth === step.p.length - 1;
  if (Array.isArray(value) && typeof key === 'number' && key < value.length) {
    const copy = value.slice();
    copy[key] = applyAt(value[key], step, depth + 1);
    return copy;
  }
  if (isObject(value) && typeof key === 'string') {
    if ('d' in step && isLast) {
      const { [key]: _removed, ...rest } = value;
      return rest;
    }
    const child = Object.hasOwn(value, key) ? value[key] : undefined;
    return { ...value, [key]: applyAt(child, step, depth + 1) };
  }
  throw new Error('This patch belongs to another version of the document.');
}
