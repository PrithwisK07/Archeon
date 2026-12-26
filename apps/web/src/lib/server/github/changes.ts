import type { CanonicalIR } from '@zero-dollar/ir-core';

const SUMMARY_LIMIT = 68;

/** Says what really changed between two exports, so the message can't be wrong. */
export function describeChanges(before: CanonicalIR | null, after: CanonicalIR): string {
  if (!before) return 'feat: create the API';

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

  if (parts.length === 0) return 'chore: update generated files';
  const type = parts.every((part) => part.startsWith('change')) ? 'refactor' : 'feat';
  const summary = `${type}: ${parts.join('; ')}`;
  return summary.length <= SUMMARY_LIMIT ? summary : `${type}: update the database design\n\n${parts.map((p) => `- ${p}`).join('\n')}`;
}
