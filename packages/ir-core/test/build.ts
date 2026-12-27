import type { CanonicalIR, Entity, Field, Relation } from '../src';
import { normalizeIR } from '../src';

export const field = (name: string, type: Field['type'] = 'string', options: Partial<Field> = {}): Field => ({
  name,
  type,
  nullable: false,
  unique: false,
  isPrimaryKey: false,
  ...options,
});
export const id = (options: Partial<Field> = {}): Field => field('id', 'uuid', { isPrimaryKey: true, ...options });
export const table = (name: string, ...fields: Field[]): Entity => ({ name, fields });
export const link = (from: string, to: string, options: Partial<Relation> = {}): Relation => {
  const [sourceEntity, sourceField] = from.split('.');
  const [targetEntity, targetField] = to.split('.');
  return { sourceEntity, sourceField, targetEntity, targetField, type: 'ONE_TO_MANY', ...options };
};
export const schema = (entities: Entity[], relations: Relation[] = [], rest: Partial<CanonicalIR> = {}): CanonicalIR =>
  normalizeIR({ entities, relations, ...rest }).ir;

/** Small repeatable random generator, so a failing case can be replayed from its seed. */
export function random(seed: number) {
  let state = seed + 0x6d2b79f5;
  const next = () => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
    chance: (p: number) => next() < p,
  };
}
