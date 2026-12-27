/** Easy to tell apart on the dark canvas. The database gives each member an index into this list. */
const COLORS = [
  '#ff8f3f', '#4cc9f0', '#f472b6', '#7ddf64', '#ffd23f', '#a78bfa',
  '#ff6b6b', '#2dd4bf', '#c6d64a', '#7aa5ff', '#f0a58f', '#e3a6ff',
];

export const personColor = (index: number): string => COLORS[((index % COLORS.length) + COLORS.length) % COLORS.length];

/** Up to two letters for an avatar. */
export function initials(name: string): string {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words.at(-1)!].map((w) => [...w][0]) : [...(words[0] ?? '?')].slice(0, 2);
  return letters.join('').toUpperCase();
}
