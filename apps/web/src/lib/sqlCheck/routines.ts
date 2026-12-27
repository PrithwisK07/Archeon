import { routineProblem, unknownNames } from '@zero-dollar/compiler';
import type { CanonicalIR, CustomSqlSnippet } from '@zero-dollar/ir-core';
import { checkDatabase } from './checkDatabase';

/** Asks before saving SQL that could not be checked. */
const saveUnchecked = () =>
  window.confirm('PostgreSQL could not be loaded in this browser, so this SQL is not checked. Save it anyway?');

/** Why this routine can't be saved, or null. Tries it on a real PostgreSQL together with the rest of the design. */
export async function routineError(ir: CanonicalIR, routine: CustomSqlSnippet): Promise<string | null> {
  const others = (ir.customSql ?? []).filter((s) => s.id !== routine.id);
  const problem = routineProblem(routine, others);
  if (problem) return problem;
  const result = await checkDatabase({ ...ir, customSql: [...others, routine] });
  if (result.status === 'refused') return `PostgreSQL: ${result.error}`;
  if (result.status === 'unavailable' && !saveUnchecked()) return 'Not saved.';
  return null;
}

/** Routines that mention tables or columns the design no longer has. */
export const outdatedRoutines = (ir: CanonicalIR): string[] =>
  (ir.customSql ?? []).flatMap((routine) => {
    const names = unknownNames(routine.sql, ir);
    return names.length > 0 ? [`${routine.name} mentions ${names.map((n) => `"${n}"`).join(', ')}`] : [];
  });
