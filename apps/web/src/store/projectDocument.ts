import { moveCustomFiles } from '@zero-dollar/compiler';
import { findRowIssues, normalizeIR, validateIR, type CanonicalIR } from '@zero-dollar/ir-core';
import { mergeJson } from '../lib/collab/merge';
import { carryRows } from '../lib/sampleData';
import type { ChatMessage } from './types';
import { normalizeNotes } from './utils';

export interface Point {
  x: number;
  y: number;
}

/** Everything that people on one project share. The keys match `open_project` in the database. */
export interface ProjectDocument {
  /** Null in a project that nobody has opened yet. */
  ir: CanonicalIR | null;
  /** Where each table is on the canvas, by table ID. */
  layout: Record<string, Point>;
  chat: ChatMessage[];
  /** Files the user has written or changed, by path. Everything else is generated. */
  files: Record<string, string>;
  repoUrl: string | null;
}

/** A document that `prepareDocument` has been through. */
export type ReadyDocument = ProjectDocument & { ir: CanonicalIR };

const COLUMNS = 3;
const GAP: Point = { x: 360, y: 300 };
const ORIGIN: Point = { x: 140, y: 60 };

export const gridPosition = (index: number): Point => ({
  x: ORIGIN.x + (index % COLUMNS) * GAP.x,
  y: ORIGIN.y + Math.floor(index / COLUMNS) * GAP.y,
});

/** Gives every table without a place the first free one. Same input, same result, for everyone. */
export function placeTables(ir: CanonicalIR, layout: ProjectDocument['layout']): ProjectDocument['layout'] {
  const missing = ir.entities.filter((e) => !layout[e.id!]);
  if (missing.length === 0) return layout;
  const next = { ...layout };
  const taken = ir.entities.flatMap((e) => layout[e.id!] ?? []);
  let slot = 0;
  for (const { id } of missing) {
    let place = gridPosition(slot++);
    while (taken.some((t) => Math.abs(t.x - place.x) < GAP.x * 0.75 && Math.abs(t.y - place.y) < GAP.y * 0.75)) {
      place = gridPosition(slot++);
    }
    next[id!] = place;
    taken.push(place);
  }
  return next;
}

/** The document with a new design, and with everything that depends on it brought along. */
export const withDesign = (document: ReadyDocument, ir: CanonicalIR): ReadyDocument =>
  ir === document.ir
    ? document
    : {
        ...document,
        ir,
        layout: placeTables(ir, document.layout),
        files: moveCustomFiles(document.files, document.ir, ir),
      };

/** Brings a stored project into the form the editor works with, and says what it changed. */
export function prepareDocument(document: ProjectDocument): { document: ReadyDocument; changes: string[] } {
  const { ir: normalized, changes } = normalizeIR(document.ir);
  const ir = carryRows({ ...normalized, notes: normalizeNotes(normalized.notes) });
  return { document: { ...document, ir, layout: placeTables(ir, document.layout) }, changes };
}

/**
 * Applies the step from `from` to `to` to a newer document. Undo and redo use this, so they
 * take back your own step and leave what others did since.
 */
export function replayStep(from: ReadyDocument, to: ReadyDocument, current: ReadyDocument): ReadyDocument {
  const part = <K extends 'ir' | 'layout' | 'files'>(key: K) => mergeJson(from[key], to[key], current[key]) as ReadyDocument[K];
  const result = { ...current, ir: part('ir'), layout: part('layout'), files: part('files') };

  const known = new Set(validateIR(current.ir).map((issue) => issue.key));
  const problem = validateIR(result.ir).find((issue) => !known.has(issue.key));
  if (problem) throw new Error(`Later changes depend on this step. ${problem.message}`);
  if (findRowIssues(result.ir).length > findRowIssues(current.ir).length) {
    throw new Error('Later changes to the sample rows depend on this step.');
  }
  return { ...result, layout: placeTables(result.ir, result.layout) };
}
