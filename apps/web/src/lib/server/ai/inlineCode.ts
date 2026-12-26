import type { CanonicalIR } from '@zero-dollar/ir-core';
import { HttpError } from '../http';
import { assertFilesParse } from '../checkCode';
import { describeDesign } from './describeDesign';
import { BadAnswer, generateChecked, withoutFence } from './generate';
import type { Model } from './model';

export interface InlineRequest {
  ir: CanonicalIR;
  prompt: string;
  /** Decides the language: a TypeScript file of the exported project, or `routine.sql`. */
  path: string;
  before: string;
  after: string;
}

const CONTEXT = {
  ts: `The file belongs to a TypeScript project on Express 5 and Prisma 6.
- Import the database client with: import { prisma } from '../lib/prisma';
- Prisma's client names a table like its model with a lower-case first letter: OrderItem is prisma.orderItem.
- Express 5 handles rejected promises, so async handlers need no try/catch.
- req.caller is { id, isAdmin } for signed-in callers.`,
  sql: `The file is a PostgreSQL 15 routine. Put table and column names in double quotes, spelled exactly as in DESIGN.`,
};

/** Writes the code for one place in a file, and refuses code that would stop the file from parsing. */
export function writeInlineCode(model: Model, request: InlineRequest): Promise<string> {
  const { ir, path, before, after } = request;
  const language = path.endsWith('.sql') ? 'sql' : 'ts';
  const parses = (code: string): string | null => {
    if (language === 'sql') return null;
    try {
      assertFilesParse({ [path]: code });
      return null;
    } catch (error) {
      if (error instanceof HttpError) return error.message;
      throw error;
    }
  };
  // A file that is already broken can't tell us anything about the new code.
  const wasValid = parses(before + after) === null;

  return generateChecked(
    model,
    {
      system: `You insert code into a file at <CURSOR>. Answer with only the text to insert: no Markdown, no explanation, no repetition of the code around it.\n${CONTEXT[language]}\nUse only tables and columns in DESIGN.`,
      prompt: `DESIGN\n${describeDesign(ir)}\n\nFILE ${path}\n${before}<CURSOR>${after}\n\nREQUEST\n${request.prompt}`,
      format: 'text',
    },
    (answer) => {
      const code = withoutFence(answer);
      if (!code) throw new BadAnswer('It was empty.');
      const problem = wasValid ? parses(before + code + after) : null;
      if (problem) throw new BadAnswer(problem);
      return code;
    }
  );
}
