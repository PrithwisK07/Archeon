import { z } from 'zod';
import { planChanges } from '../../../../../lib/server/ai/architect';
import { Design, Prompt, aiRoute } from '../../../../../lib/server/ai/request';

export const maxDuration = 60;

const Body = z.strictObject({
  ir: Design,
  prompt: Prompt,
  selectedTable: z.string().max(100).optional(),
  history: z
    .array(z.strictObject({ role: z.enum(['user', 'assistant', 'refused']), content: z.string().max(2000) }))
    .max(12)
    .default([]),
});

/** Plans schema changes. Every returned plan has already been applied to a copy of the design. */
export const POST = aiRoute('ai/generate', Body, planChanges);
