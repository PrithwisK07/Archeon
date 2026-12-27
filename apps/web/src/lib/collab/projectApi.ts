import type { PostgrestError } from '@supabase/supabase-js';
import { getSupabase } from '../supabase/client';
import type { Person } from '../../store/types';
import type { ProjectDocument } from '../../store/projectDocument';
import { TransportError, type ChangeLog, type CommitResult, type Stored, type Transport, type TransportErrorKind } from './syncEngine';

export type LinkRole = 'viewer' | 'editor';

export interface ProjectAccess {
  role: Person['role'];
  /** Part of the channel names. It changes when someone is removed. */
  version: number;
  people: Person[];
}

export interface OpenedProject extends Stored<ProjectDocument> {
  name: string;
  access: ProjectAccess;
}

// Postgres and PostgREST codes for "there is no such function".
const NOT_INSTALLED = new Set(['42883', 'PGRST202']);

function toError({ code, message }: Pick<PostgrestError, 'code' | 'message'>, status: number): TransportError {
  if (NOT_INSTALLED.has(code)) {
    return new TransportError('refused', 'The database is missing an update. Run the SQL files in supabase/migrations, then reload.');
  }
  const kind: TransportErrorKind = code === '42501' ? 'denied' : /^(22|23)/.test(code ?? '') || status === 413 ? 'refused' : 'network';
  return new TransportError(kind, message);
}

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error, status } = await getSupabase().rpc(name, args);
  if (error) throw toError(error, status);
  return data as T;
}

export const getAccess = (id: string) => call<ProjectAccess | null>('project_access', { p_project: id });

export const joinProject = (token: string) => call<string | null>('join_project', { p_token: token });

export const setShareLink = (id: string, role: LinkRole, action: 'on' | 'off' | 'new') =>
  call<string | null>('set_share_link', { p_project: id, p_role: role, p_action: action });

export const setMemberRole = (id: string, userId: string, role: LinkRole | null) =>
  call<void>('set_member_role', { p_project: id, p_user: userId, p_role: role });

/** The tokens of the links that are on. Only the owner gets any. */
export async function getShareLinks(id: string): Promise<Partial<Record<LinkRole, string>>> {
  const { data, error, status } = await getSupabase().from('project_links').select('role, token').eq('project_id', id);
  if (error) throw toError(error, status);
  return Object.fromEntries(data.map((link) => [link.role, link.token]));
}

/** Null when the project does not exist or the caller has no access; the two look the same. */
export async function openProject(id: string): Promise<OpenedProject | null> {
  const data = await call<{
    name: string;
    snapshot_revision: number;
    state: ProjectDocument;
    log: ChangeLog;
    access: ProjectAccess;
  } | null>('open_project', { p_project: id });
  return data && { name: data.name, document: data.state, revision: data.snapshot_revision, log: data.log, access: data.access };
}

export const projectTransport = (id: string): Transport<ProjectDocument> => ({
  open: async () => {
    const project = await openProject(id);
    if (!project) throw new TransportError('denied', 'You no longer have access to this project.');
    return project;
  },
  commit: (base, changeId, patch) =>
    call<CommitResult>('commit_change', { p_project: id, p_base: base, p_change_id: changeId, p_patch: patch }),
  changesSince: (revision) => call<ChangeLog>('changes_since', { p_project: id, p_revision: revision }),
  saveSnapshot: (revision, state) => call('save_snapshot', { p_project: id, p_revision: revision, p_state: state }),
});
