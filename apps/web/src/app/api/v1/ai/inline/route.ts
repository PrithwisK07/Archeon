import { z } from 'zod';
import { isEditableFile } from '@zero-dollar/compiler';
import { writeInlineCode } from '../../../../../lib/server/ai/inlineCode';
import { Design, Prompt, aiRoute } from '../../../../../lib/server/ai/request';

export const maxDuration = 60;

const Body = z.strictObject({
  ir: Design,
  prompt: Prompt,
  path: z.string().refine((path) => path === 'routine.sql' || isEditableFile(path), 'This file cannot be edited.'),
  before: z.string().max(100_000),
  after: z.string().max(100_000),
});

export const POST = aiRoute('ai/inline', Body, async (model, body) => ({ code: await writeInlineCode(model, body) }));
