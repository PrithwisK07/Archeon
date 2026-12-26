import { HttpError } from '../http';
import { TruncatedError, type Model, type ModelRequest } from './model';

const MAX_ATTEMPTS = 3;
const TOTAL_TIMEOUT_MS = 55_000;
const ECHO_LIMIT = 4_000;

/** A fault in an answer that the model can correct. The message is sent back to it. */
export class BadAnswer extends Error {}

/**
 * Asks until `accept` takes the answer, telling the model exactly what was wrong each time.
 * What `accept` refuses never reaches the user.
 */
export async function generateChecked<T>(
  model: Model,
  request: ModelRequest,
  accept: (answer: string) => T | Promise<T>
): Promise<T> {
  const signal = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  let problem = '';
  let prompt = request.prompt;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !signal.aborted; attempt++) {
    let answer: string;
    try {
      answer = await model({ ...request, prompt }, signal);
    } catch (error) {
      if (signal.aborted) break;
      if (!(error instanceof TruncatedError)) throw error;
      throw new HttpError(422, 'That is too much for one request. Ask for fewer changes at a time.', 'AI_TOO_LONG');
    }
    try {
      return await accept(answer);
    } catch (error) {
      if (!(error instanceof BadAnswer)) throw error;
      problem = error.message;
      prompt = `${request.prompt}\n\nYour previous answer was refused and changed nothing:\n${answer.slice(0, ECHO_LIMIT)}\n\nWhy it was refused:\n${problem}\n\nAnswer the request again in full, without that problem.`;
    }
  }
  if (!problem) throw new HttpError(504, 'The AI took too long. Nothing was changed.', 'AI_TIMEOUT');
  throw new HttpError(422, `The AI could not find a valid answer, so nothing was changed. ${problem}`, 'AI_INVALID');
}

/** Removes the code fence that models add even when told not to. */
export const withoutFence = (answer: string) =>
  answer.trim().replace(/^```[\w-]*\r?\n([\s\S]*?)\r?\n?```$/, '$1').trim();
