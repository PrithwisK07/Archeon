import { RequestError, findEntity, primaryKeyOf, type CanonicalIR } from '@zero-dollar/ir-core';
import { sameJson } from './collab/patch';

/**
 * Remembers a row by its key instead of its position, which moves when someone else adds or
 * deletes rows. Returns a function that finds it again, or throws when it is gone.
 */
export function rowReference(ir: CanonicalIR, table: string, index: number): (ir: CanonicalIR) => number {
  const entity = findEntity(ir, table);
  const row = entity?.seedData?.[index];
  const key = entity ? primaryKeyOf(entity) : [];
  const sameKey = (other: Record<string, unknown>) => key.every((column) => sameJson(other[column], row?.[column]));
  const isKey = key.length > 0 && entity!.seedData!.filter(sameKey).length === 1;

  return (current) => {
    const rows = findEntity(current, table)?.seedData ?? [];
    const at = row && sameJson(rows[index], row) ? index : rows.findIndex((r) => (isKey ? sameKey(r) : sameJson(r, row)));
    if (!row || at < 0) throw new RequestError(404, 'NOT_FOUND', 'Someone else changed or deleted this row.');
    return at;
  };
}
