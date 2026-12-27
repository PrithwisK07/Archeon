import type { CanonicalIR } from '@zero-dollar/ir-core';
import { sameJson } from './collab/patch';

/** What `after` no longer has. IDs survive renames, so a rename is not a removal. */
export function removedParts(before: CanonicalIR, after: CanonicalIR): string[] {
  const customSql = (ir: CanonicalIR) => ir.customSql ?? [];
  return [
    ...before.entities.flatMap((table) => {
      const kept = after.entities.find((e) => e.id === table.id);
      if (!kept) return [`table ${table.name}`];
      return table.fields.filter((f) => !kept.fields.some((k) => k.id === f.id)).map((f) => `column ${table.name}.${f.name}`);
    }),
    ...customSql(before).filter((s) => !customSql(after).some((a) => a.id === s.id)).map((s) => `routine ${s.name}`),
  ];
}

/** What really changed between two designs, in words. Computed, so it can't be wrong. */
export function changedParts(before: CanonicalIR, after: CanonicalIR): string[] {
  const about = (ir: CanonicalIR, id: string | undefined, name: string) =>
    JSON.stringify([
      { ...ir.entities.find((e) => e.id === id), position: undefined },
      ir.relations.filter((r) => r.targetEntity === name),
    ]);
  const parts: string[] = [];
  const add = (verb: string, names: string[]) => names.length > 0 && parts.push(`${verb} ${names.join(', ')}`);

  const previous = (id: string | undefined) => before.entities.find((e) => e.id === id);
  add('add', after.entities.filter((e) => !previous(e.id)).map((e) => e.name));
  add('remove', before.entities.filter((e) => !after.entities.some((a) => a.id === e.id)).map((e) => e.name));
  add('rename', after.entities.flatMap((e) => {
    const old = previous(e.id);
    return old && old.name !== e.name ? [`${old.name} to ${e.name}`] : [];
  }));
  add('change', after.entities
    .filter((e) => {
      const old = previous(e.id);
      return old && old.name === e.name && about(before, old.id, old.name) !== about(after, e.id, e.name);
    })
    .map((e) => e.name));
  if (JSON.stringify(before.endpoints) !== JSON.stringify(after.endpoints)) parts.push('update endpoints');
  if (JSON.stringify(before.enums) !== JSON.stringify(after.enums)) parts.push('update enums');
  const sql = (ir: CanonicalIR) => JSON.stringify(ir.customSql ?? []);
  if (sql(before) !== sql(after)) parts.push('update SQL routines');
  return parts;
}

/** IDs of the tables in `after` that are new or look different, for pointing them out. */
export const changedTableIds = (before: CanonicalIR, after: CanonicalIR): string[] =>
  after.entities
    .filter((table) => {
      const old = before.entities.find((e) => e.id === table.id);
      const shape = ({ seedData: _, ...rest }: CanonicalIR['entities'][number]) => rest;
      return !old || !sameJson(shape(old), shape(table));
    })
    .map((table) => table.id!);
