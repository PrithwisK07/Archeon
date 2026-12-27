import type { CanonicalIR } from '@zero-dollar/ir-core';
import { getSupabase } from '../supabase/client';
import type { ChatMessage, LoadedProject } from '../../store/types';
import type { SaveResult } from './autosaver';

export interface ProjectSnapshot {
  ir_state: CanonicalIR;
  chat_history: ChatMessage[];
  exported_repo_url: string | null;
  custom_files: Record<string, string>;
}

export class ProjectLoadError extends Error {
  constructor(
    message: string,
    readonly kind: 'not-found' | 'failed'
  ) {
    super(message);
  }
}

// Postgres and PostgREST codes for "that column does not exist".
const MISSING_COLUMN = new Set(['42703', 'PGRST204']);

export async function loadProject(id: string): Promise<LoadedProject & { revision: number }> {
  const { data, error } = await getSupabase()
    .from('projects')
    .select('name, ir_state, chat_history, exported_repo_url, custom_files, revision')
    .eq('id', id)
    .maybeSingle();

  if (error && MISSING_COLUMN.has(error.code)) {
    throw new ProjectLoadError(
      'The database is missing an update. Run the SQL files in supabase/migrations, then reload.',
      'failed'
    );
  }
  if (error) throw new ProjectLoadError(`Could not load this project: ${error.message}`, 'failed');
  if (!data) throw new ProjectLoadError('This project does not exist or is not yours.', 'not-found');

  return {
    name: data.name,
    ir: data.ir_state,
    chatHistory: data.chat_history,
    repoUrl: data.exported_repo_url,
    customFiles: data.custom_files,
    revision: Number(data.revision),
  };
}

/** Saves only if the stored revision is still the one this tab is based on. */
export async function saveProject(
  id: string,
  snapshot: ProjectSnapshot,
  revision: number
): Promise<SaveResult> {
  const { data, error } = await getSupabase()
    .from('projects')
    .update(snapshot)
    .eq('id', id)
    .eq('revision', revision)
    .select('revision');

  if (error) {
    console.error('Project save failed:', error);
    return { ok: false };
  }
  // No matching row: someone saved first, or access was lost. Neither may show as saved.
  if (data.length === 0) return { ok: false, conflict: true };
  return { ok: true, revision: Number(data[0].revision) };
}
