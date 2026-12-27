import type { CanonicalIR } from '@zero-dollar/ir-core';
import { changedParts } from '../../schemaDiff';

const SUMMARY_LIMIT = 68;

/** Describes an export by what changed since the last one. */
export function describeChanges(before: CanonicalIR | null, after: CanonicalIR): string {
  if (!before) return 'feat: create the API';
  const parts = changedParts(before, after);
  if (parts.length === 0) return 'chore: update generated files';
  const type = parts.every((part) => part.startsWith('change')) ? 'refactor' : 'feat';
  const summary = `${type}: ${parts.join('; ')}`;
  return summary.length <= SUMMARY_LIMIT ? summary : `${type}: update the database design\n\n${parts.map((p) => `- ${p}`).join('\n')}`;
}
