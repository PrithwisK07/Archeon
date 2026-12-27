import type { Caller } from './lib/auth';

export type Action = 'list' | 'read' | 'create' | 'update' | 'delete';

/**
 * Decides who may do what. Every generated route asks this first.
 *
 * You can edit this file. As it stands, any signed-in caller can use every table, so
 * tighten it before real users arrive. For example, to make deletes admin-only:
 *
 *   if (action === 'delete') return caller.isAdmin;
 */
export function canAccess(caller: Caller, action: Action, table: string): boolean {
  void caller;
  void action;
  void table;
  return true;
}
