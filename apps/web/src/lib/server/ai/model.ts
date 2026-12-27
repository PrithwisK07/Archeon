import Groq from 'groq-sdk';
import { GoogleGenAI, FinishReason } from '@google/genai';
import { HttpError } from '../http';

export interface ModelRequest {
  system: string;
  prompt: string;
  format: 'json' | 'text';
}

/** Answers one request, or throws. An answer that was cut off is an error, never a shorter answer. */
export type Model = (request: ModelRequest, signal: AbortSignal) => Promise<string>;

export class TruncatedError extends Error {}

const MAX_OUTPUT_TOKENS = 16_000;
const CALL_TIMEOUT_MS = 25_000;

const groqModel = (apiKey: string): Model => {
  const client = new Groq({ apiKey, maxRetries: 1, timeout: CALL_TIMEOUT_MS });
  return async ({ system, prompt, format }, signal) => {
    const completion = await client.chat.completions.create(
      {
        model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
        // The same request should get the same answer.
        temperature: 0,
        seed: 1,
        max_completion_tokens: MAX_OUTPUT_TOKENS,
        response_format: { type: format === 'json' ? 'json_object' : 'text' },
      },
      { signal }
    );
    const choice = completion.choices[0];
    if (choice?.finish_reason === 'length') throw new TruncatedError();
    return choice?.message?.content ?? '';
  };
};

const geminiModel = (apiKey: string): Model => {
  const client = new GoogleGenAI({ apiKey, httpOptions: { timeout: CALL_TIMEOUT_MS } });
  return async ({ system, prompt, format }, signal) => {
    const response = await client.models.generateContent({
      model: process.env.GEMINI_MODEL || 'gemini-3.6-flash',
      contents: prompt,
      config: {
        systemInstruction: system,
        temperature: 0,
        seed: 1,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        responseMimeType: format === 'json' ? 'application/json' : 'text/plain',
        abortSignal: signal,
      },
    });
    if (response.candidates?.[0]?.finishReason === FinishReason.MAX_TOKENS) throw new TruncatedError();
    return response.text ?? '';
  };
};

/** Uses the first model, and the next ones only when it can't be reached. */
export function withFallback(models: Model[]): Model {
  return async (request, signal) => {
    for (const [index, model] of models.entries()) {
      try {
        return await model(request, signal);
      } catch (error) {
        if (error instanceof TruncatedError || signal.aborted) throw error;
        console.warn(`[ai] provider ${index + 1} of ${models.length} failed:`, error instanceof Error ? error.message : error);
      }
    }
    throw new HttpError(502, 'The AI service is not available right now. Nothing was changed.', 'AI_UNAVAILABLE');
  };
}

/** Clients are made on use, so a missing key can't break unrelated routes or the build. */
export function defaultModel(): Model {
  const { GROQ_API_KEY, GEMINI_API_KEY } = process.env;
  const models = [
    ...(GROQ_API_KEY ? [groqModel(GROQ_API_KEY)] : []),
    ...(GEMINI_API_KEY ? [geminiModel(GEMINI_API_KEY)] : []),
  ];
  if (models.length === 0) {
    throw new HttpError(503, 'AI is not set up on this server. Add GROQ_API_KEY or GEMINI_API_KEY.', 'AI_NOT_CONFIGURED');
  }
  return withFallback(models);
}
