import {
  foreignKeysOf,
  primaryKeyOf,
  type CanonicalIR,
  type Entity,
  type ForeignKey,
} from '@zero-dollar/ir-core';

/** One column of a foreign key, for views that work column by column. */
export interface ColumnLink {
  key: ForeignKey;
  parent: string;
  parentColumn: string;
  child: string;
  childColumn: string;
}

export const columnLinksOf = (ir: CanonicalIR): ColumnLink[] =>
  foreignKeysOf(ir).flatMap((key) =>
    key.childColumns.map((childColumn, i) => ({
      key,
      parent: key.parent,
      parentColumn: key.parentColumns[i],
      child: key.child,
      childColumn,
    }))
  );

/** Identifies a row in the UI. Composite keys are joined the way the API writes them: `a::b`. */
export const rowKey = (entity: Entity, row: Record<string, unknown>): string =>
  primaryKeyOf(entity)
    .map((column) => String(row[column] ?? ''))
    .join('::');
