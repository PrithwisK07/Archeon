import { z } from 'zod';
import {
  LLMResponseSchema,
  SchemaRuleError,
  applyActions,
  type CanonicalIR,
  type LLMResponse,
} from '@zero-dollar/ir-core';
import { describeDesign } from './describeDesign';
import { BadAnswer, generateChecked, withoutFence } from './generate';
import type { Model } from './model';

export interface ChatTurn {
  role: 'user' | 'assistant' | 'refused';
  content: string;
}

export interface ArchitectRequest {
  ir: CanonicalIR;
  prompt: string;
  selectedTable?: string;
  history: ChatTurn[];
}

// The shape comes from the schema that checks the answer, so the two can't disagree.
const ANSWER_SHAPE = JSON.stringify(z.toJSONSchema(LLMResponseSchema, { io: 'input' }));

const SYSTEM = `You change the design of a PostgreSQL database and its REST API. Answer with one JSON object and nothing else.

WHEN TO ACT
- Do exactly what the request asks. Do not rename, remove or "improve" anything it does not mention.
- For a question, or a request you can't fulfil with the actions below, return "actions": [] and answer in "reasoning".
- If the request is unclear, or could delete something the user may not expect, return "actions": [] and ask in "reasoning".
- "reasoning" is short Markdown for the user. Do not claim a change that is not in "actions".

HOW ACTIONS WORK
- All actions apply together, in order, or none do. New relations are applied last.
- Refer only to tables, columns, enums and endpoints in DESIGN, or created earlier in the same answer. Names are case-sensitive.
- UPDATE actions change only the properties you send. Send only what changes.
- Rename with UPDATE_ENTITY or UPDATE_FIELD. Never remove and add again: that deletes the data.
- UPDATE_ENTITY "indexes" and UPDATE_ENUM "values" replace the whole list, so repeat the entries that stay.

TABLES AND COLUMNS
- Every table needs a primary key. Unless told otherwise: "id", type "uuid", isPrimaryKey true, defaultValue "uuid()".
- Types: string, integer, number (exact decimal), boolean, uuid, datetime, json. Use integer for counts and number for money.
- Column types can't be lists. Use a second table instead.
- defaultValue is a plain value, or "now()" for a datetime, or "uuid()" for a uuid. It can't be another expression.
- For a fixed set of values use ADD_ENUM, then a string column with "enumName".
- Set "hidden": true on password hashes and secrets, and "adminOnly": true on columns such as roles that users must not set.

RELATIONS
- sourceEntity is the PARENT, the table that is referenced. targetEntity is the CHILD, the table that holds the foreign key.
  "A user has many posts": sourceEntity "User", sourceField "id", targetEntity "Post", targetField "user_id", type "ONE_TO_MANY".
- Leave out targetField to have the foreign key column created with the right type. If you name one, it must exist or be added in the same answer, with the type of the parent's key.
- MANY_TO_MANY needs only the two tables. The join table is created for you.
- onDelete "SET NULL" needs a nullable foreign key column.

ENDPOINTS
- Every table already has list, read, create, update and delete routes under /v1. Add endpoints only for other operations.
- An endpoint requires sign-in unless "middlewares" is ["public"].

JSON SCHEMA OF YOUR ANSWER
${ANSWER_SHAPE}`;

function buildPrompt({ ir, prompt, selectedTable, history }: ArchitectRequest): string {
  const labels = { user: 'User', assistant: 'You', refused: 'Refused, nothing changed' };
  return [
    `DESIGN (current, complete)\n${describeDesign(ir)}`,
    selectedTable && `The user has selected the table ${selectedTable}.`,
    history.length > 0 &&
      `EARLIER MESSAGES (for context only; what was applied is already in DESIGN)\n${history.map((t) => `${labels[t.role]}: ${t.content}`).join('\n')}`,
    `REQUEST\n${prompt}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Turns zod's errors into instructions: where, and what was expected. */
const explain = (error: z.ZodError) =>
  error.issues
    .slice(0, 8)
    .map((issue) => `- ${issue.path.join('.') || 'answer'}: ${issue.message}`)
    .join('\n');

/** Accepts an answer only if it has the right shape and really applies to this design. */
export function checkAnswer(ir: CanonicalIR, answer: string): LLMResponse {
  let json: unknown;
  try {
    json = JSON.parse(withoutFence(answer));
  } catch {
    throw new BadAnswer('It was not valid JSON.');
  }
  const parsed = LLMResponseSchema.safeParse(json);
  if (!parsed.success) throw new BadAnswer(explain(parsed.error));
  try {
    applyActions(ir, parsed.data.actions);
  } catch (error) {
    if (error instanceof SchemaRuleError) throw new BadAnswer(error.message);
    throw error;
  }
  return parsed.data;
}

export const planChanges = (model: Model, request: ArchitectRequest): Promise<LLMResponse> =>
  generateChecked(model, { system: SYSTEM, prompt: buildPrompt(request), format: 'json' }, (answer) =>
    checkAnswer(request.ir, answer)
  );
