import { routineProblem, unknownNames } from '@zero-dollar/compiler';
import type { CanonicalIR, CustomSqlSnippet } from '@zero-dollar/ir-core';
import { describeDesign } from './describeDesign';
import { BadAnswer, generateChecked, withoutFence } from './generate';
import type { Model } from './model';

export interface RoutineRequest {
  ir: CanonicalIR;
  type: Exclude<CustomSqlSnippet['type'], 'RAW_MIGRATION'>;
  name: string;
  targetEntity?: string;
  prompt: string;
  /** SQL that PostgreSQL refused, and what it said. */
  refused?: { sql: string; error: string };
}

const SYSTEM = `You write PostgreSQL 15 routines. Answer with SQL only: no Markdown, no explanation.

- Create exactly one routine of the requested kind, with exactly the requested name.
- For a trigger, first create its function, named like the trigger with "_fn" added, then the trigger.
- Write CREATE FUNCTION, CREATE PROCEDURE or CREATE TRIGGER, and no other statement outside their bodies.
- Put every table and column name in double quotes, spelled exactly as in DESIGN. Use nothing that is not in DESIGN.
- Use LANGUAGE plpgsql and dollar-quoted bodies.
- integer is INTEGER, number is DECIMAL(65,30), string is TEXT, datetime is TIMESTAMPTZ(3), uuid is UUID, json is JSONB. An enum column has the enum's type, with its name in double quotes.
- A row-level AFTER trigger returns NULL. A BEFORE trigger returns NEW, or OLD on delete.`;

const KINDS = { TRIGGER: 'trigger', FUNCTION: 'function', STORED_PROCEDURE: 'procedure' };

/** Writes one routine. The browser then runs it on a real PostgreSQL before it is saved. */
export function writeRoutine(model: Model, request: RoutineRequest): Promise<string> {
  const { ir, type, name, targetEntity, refused } = request;
  const prompt = [
    `DESIGN\n${describeDesign(ir)}`,
    `REQUEST\nCreate a ${KINDS[type]} named "${name}"${targetEntity ? ` for table "${targetEntity}"` : ''}: ${request.prompt}`,
    refused && `PostgreSQL refused this earlier version:\n${refused.sql}\n\nIts error:\n${refused.error}\n\nFix it.`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return generateChecked(model, { system: SYSTEM, prompt, format: 'text' }, (answer) => {
    const sql = withoutFence(answer);
    const problem = routineProblem({ id: '', name, type, sql }, ir.customSql);
    if (problem) throw new BadAnswer(problem);
    const unknown = unknownNames(sql, ir);
    if (unknown.length > 0) throw new BadAnswer(`These names are not in DESIGN: ${unknown.join(', ')}.`);
    return sql;
  });
}
