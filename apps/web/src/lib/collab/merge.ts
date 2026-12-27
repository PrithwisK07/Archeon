import { commonEnds, isObject, sameJson } from './patch';

/**
 * Applies the change from `base` to `mine` to `theirs`, a later version of the same text.
 * Changes in different places are both kept. Where they overlap, both new texts are kept.
 */
export function mergeText(base: string, mine: string, theirs: string): string {
  if (theirs === base || theirs === mine) return mine;
  if (mine === base) return theirs;
  const change = (to: string) => {
    const { start, end } = commonEnds(base.length, to.length, (i, j) => base[i] === to[j]);
    return { from: start, to: base.length - end, text: to.slice(start, to.length - end) };
  };
  const a = change(mine);
  const b = change(theirs);
  if (a.to <= b.from && !(a.from === b.from)) return base.slice(0, a.from) + a.text + base.slice(a.to, b.from) + b.text + base.slice(b.to);
  if (b.to <= a.from) return base.slice(0, b.from) + b.text + base.slice(b.to, a.from) + a.text + base.slice(a.to);
  return base.slice(0, Math.min(a.from, b.from)) + b.text + a.text + base.slice(Math.max(a.to, b.to));
}

const ABSENT = undefined;

/** What identifies a list item across versions. Lists without such a value are merged as one piece. */
function keyOf(item: unknown): string | undefined {
  if (typeof item === 'string') return item;
  if (!isObject(item)) return undefined;
  if (typeof item.id === 'string') return `id:${item.id}`;
  if (typeof item.path === 'string' && 'middlewares' in item) return `path:${item.method} ${item.path}`;
  if (typeof item.name === 'string' && Array.isArray(item.values)) return `name:${item.name}`;
  // Sample rows can have any columns, so without an ID the whole row is its identity.
  return JSON.stringify(item);
}

function keyed(list: unknown[]): Map<string, unknown> | null {
  const map = new Map<string, unknown>();
  for (const item of list) {
    const key = keyOf(item);
    if (key === undefined || map.has(key)) return null;
    map.set(key, item);
  }
  return map;
}

/**
 * Applies the change from `base` to `mine` to `theirs`. Where both changed the same value,
 * `theirs` stays. Undo uses this, so it only takes back what is still the way you left it.
 */
export function mergeJson(base: unknown, mine: unknown, theirs: unknown): unknown {
  if (sameJson(base, mine)) return theirs;
  if (sameJson(base, theirs)) return mine;
  if (isObject(base) && isObject(mine) && isObject(theirs)) {
    const merged: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = mergeJson(base[key], mine[key], theirs[key]);
      if (value !== ABSENT) merged[key] = value;
    }
    return merged;
  }
  if (Array.isArray(base) && Array.isArray(mine) && Array.isArray(theirs)) {
    const [b, m, t] = [keyed(base), keyed(mine), keyed(theirs)];
    if (b && m && t) return mergeLists(b, m, t);
  }
  return theirs;
}

function mergeLists(base: Map<string, unknown>, mine: Map<string, unknown>, theirs: Map<string, unknown>): unknown[] {
  const result: [string, unknown][] = [];
  for (const [key, item] of theirs) {
    if (base.has(key) && !mine.has(key)) continue;
    result.push([key, mine.has(key) ? mergeJson(base.get(key), mine.get(key), item) : item]);
  }
  // Items that only `mine` has go back behind the neighbour they had there.
  let previous: string | undefined;
  for (const [key, item] of mine) {
    if (!base.has(key) && !theirs.has(key)) {
      const at = result.findIndex(([other]) => other === previous);
      result.splice(at + 1, 0, [key, item]);
    }
    previous = key;
  }
  return result.map(([, item]) => item);
}
