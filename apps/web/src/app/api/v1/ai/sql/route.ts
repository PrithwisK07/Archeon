import { z } from 'zod';
import { Design, Prompt, aiRoute } from '../../../../../lib/server/ai/request';
import { writeRoutine } from '../../../../../lib/server/ai/routine';

export const maxDuration = 60;

const Body = z.strictObject({
  ir: Design,
  type: z.enum(['TRIGGER', 'FUNCTION', 'STORED_PROCEDURE']),
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/),
  targetEntity: z.string().max(100).optional(),
  prompt: Prompt,
  refused: z.strictObject({ sql: z.string().max(50_000), error: z.string().max(2000) }).optional(),
});

export const POST = aiRoute('ai/sql', Body, async (model, body) => ({ sql: await writeRoutine(model, body) }));
