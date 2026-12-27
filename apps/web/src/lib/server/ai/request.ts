import { NextResponse, type NextRequest } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { CanonicalIRSchema } from '@zero-dollar/ir-core';
import { exportedDesign } from '../../exportedDesign';
import { requireUser } from '../auth';
import { HttpError, errorResponse, parseBody } from '../http';
import { defaultModel, type Model } from './model';

const MAX_BYTES = 2 * 1024 * 1024;

export const Prompt = z.string().trim().min(1, 'Write a request first.').max(4000, 'Keep requests under 4000 characters.');

/** The design under edit. Sample rows are dropped on arrival, so they can't reach a model. */
export const Design = CanonicalIRSchema.transform(exportedDesign);

/** Counts one AI request against the caller's limits, in the database. */
async function consumeQuota(supabase: SupabaseClient): Promise<void> {
  const { data, error } = await supabase.rpc('consume_ai_quota').single<{
    allowed: boolean;
    retry_after_seconds: number;
  }>();
  if (error) {
    console.error('[ai] quota check failed:', error.message);
    throw new HttpError(503, 'AI limits are not set up. Run the SQL files in supabase/migrations.', 'AI_NOT_CONFIGURED');
  }
  if (data.allowed) return;
  const minutes = Math.ceil(data.retry_after_seconds / 60);
  const wait = minutes <= 1 ? `${data.retry_after_seconds} seconds` : minutes < 120 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`;
  throw new HttpError(429, `You have reached the AI limit. Try again in ${wait}.`, 'AI_LIMIT');
}

/** An AI route: a signed-in caller, a checked body and a quota, in that order, before any model runs. */
export function aiRoute<T extends z.ZodType>(
  label: string,
  schema: T,
  run: (model: Model, body: z.output<T>) => Promise<object>
) {
  return async (req: NextRequest) => {
    try {
      const { supabase } = await requireUser(req);
      const body = await parseBody(req, schema, MAX_BYTES);
      const model = defaultModel();
      await consumeQuota(supabase);
      return NextResponse.json(await run(model, body));
    } catch (error) {
      return errorResponse(error, label);
    }
  };
}
