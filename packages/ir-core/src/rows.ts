import { RequestError, parseValue, type FieldIssue } from './contract';
import { hasStoredDefault, isAutoIncrement, isGeneratedUuid } from './policy';
import { findEntity, foreignKeysOf, primaryKeyOf, type ForeignKey } from './relations';
import type { CanonicalIR, Entity, Field } from './schema';
import { defaultFunction } from './validate';

export type Row = Record<string, unknown>;

/** Values Postgres would produce itself. Replaceable, so results can be repeated in tests. */
export interface RowEnvironment {
  now: () => string;
  uuid: () => string;
}
const systemEnvironment: RowEnvironment = {
  now: () => new Date().toISOString(),
  uuid: () => crypto.randomUUID(),
};

const plural = (n: number) => (n === 1 ? '1 row' : `${n} rows`);
const list = (columns: string[]) => columns.join(', ');

const conflict = (code: 'CONFLICT' | 'FOREIGN_KEY', message: string, issues: FieldIssue[] = []) =>
  new RequestError(409, code, message, issues);

/** A comparable key for some columns of a row, or null when one is null: SQL nulls never match. */
function tuple(row: Row, columns: string[]): string | null {
  const values = columns.map((c) => row[c]);
  return values.some((v) => v === null || v === undefined) ? null : JSON.stringify(values);
}

function uniqueSets(entity: Entity): string[][] {
  return [
    primaryKeyOf(entity),
    ...entity.fields.filter((f) => f.unique).map((f) => [f.name]),
    ...(entity.indexes ?? []).filter((i) => i.unique).map((i) => i.fields),
  ];
}

export function defaultValueOf(ir: CanonicalIR, entity: Entity, field: Field, env = systemEnvironment): unknown {
  if (hasStoredDefault(field)) {
    const generated = defaultFunction(field);
    if (generated === 'now') return env.now();
    if (generated === 'uuid') return env.uuid();
    if (field.type === 'json') return JSON.parse(String(field.defaultValue));
    const values = ir.enums.find((e) => e.name === field.enumName)?.values;
    const parsed = parseValue({ type: field.type, values }, field.defaultValue);
    return parsed.ok ? parsed.value : field.defaultValue;
  }
  if (isGeneratedUuid(ir, entity, field)) return env.uuid();
  if (isAutoIncrement(ir, entity, field)) {
    const used = (entity.seedData ?? []).map((r) => Number(r[field.name])).filter(Number.isFinite);
    return Math.max(0, ...used) + 1;
  }
  return null;
}

/**
 * Applies one statement to the sample rows the way PostgreSQL would: referential actions run
 * depth first in the order the constraints were created, RESTRICT is checked at that moment,
 * and every changed row must meet all constraints at the end. Nothing is applied on failure.
 */
class Statement {
  readonly ir: CanonicalIR;
  private readonly keys: ForeignKey[];
  private readonly touched = new Map<Row, Entity>();
  affected = 0;

  constructor(source: CanonicalIR) {
    this.ir = {
      ...source,
      entities: source.entities.map((e) => ({ ...e, seedData: (e.seedData ?? []).map((row) => ({ ...row })) })),
    };
    this.keys = foreignKeysOf(this.ir);
  }

  entity(name: string): Entity {
    const entity = findEntity(this.ir, name);
    if (!entity) throw new RequestError(404, 'NOT_FOUND', `Table "${name}" does not exist.`);
    return entity;
  }

  row(table: string, index: number): Row {
    const row = this.entity(table).seedData?.[index];
    if (!row) throw new RequestError(404, 'NOT_FOUND', 'That row does not exist.');
    return row;
  }

  insert(table: string, values: Row, env: RowEnvironment): Row {
    const entity = this.entity(table);
    const row: Row = {};
    for (const field of entity.fields) {
      row[field.name] = values[field.name] !== undefined ? values[field.name] : defaultValueOf(this.ir, entity, field, env);
    }
    entity.seedData!.push(row);
    this.touched.set(row, entity);
    return row;
  }

  update(table: string, changes: [Row, Row][]): void {
    const entity = this.entity(table);
    const before = changes.map(([row]) => ({ ...row }));
    changes.forEach(([row, patch]) => {
      Object.assign(row, patch);
      this.touched.set(row, entity);
    });
    changes.forEach(([row], i) => {
      for (const key of this.keys.filter((k) => k.parent === table)) {
        const old = tuple(before[i], key.parentColumns);
        if (old === null || old === tuple(row, key.parentColumns)) continue;
        this.react(key, key.onUpdate, old, row);
      }
    });
  }

  remove(table: string, rows: Row[]): void {
    const entity = this.entity(table);
    const removing = new Set(rows);
    const present = entity.seedData!.filter((row) => removing.has(row));
    entity.seedData = entity.seedData!.filter((row) => !removing.has(row));
    present.forEach((row) => this.touched.delete(row));
    this.affected += present.length;
    for (const row of present) {
      for (const key of this.keys.filter((k) => k.parent === table)) {
        const old = tuple(row, key.parentColumns);
        if (old !== null) this.react(key, key.onDelete, old, null);
      }
    }
  }

  private react(key: ForeignKey, rule: ForeignKey['onDelete'], old: string, parent: Row | null): void {
    const child = this.entity(key.child);
    const dependents = child.seedData!.filter((row) => tuple(row, key.childColumns) === old);
    if (dependents.length === 0) return;

    const set = (value: (column: string, i: number) => unknown) =>
      this.update(
        key.child,
        dependents.map((row) => [row, Object.fromEntries(key.childColumns.map((c, i) => [c, value(c, i)]))])
      );
    switch (rule) {
      case 'RESTRICT':
        throw conflict('FOREIGN_KEY', `${plural(dependents.length)} in "${key.child}" still use this "${key.parent}" row through ${list(key.childColumns)}.`);
      case 'CASCADE':
        if (parent) set((_c, i) => parent[key.parentColumns[i]]);
        else this.remove(key.child, dependents);
        return;
      case 'SET NULL':
        return set(() => null);
      case 'SET DEFAULT':
        return set((column) => defaultValueOf(this.ir, child, child.fields.find((f) => f.name === column)!));
    }
  }

  finish(): CanonicalIR {
    for (const [row, entity] of this.touched) {
      const [problem] = rowProblems(this.ir, this.keys, entity, row);
      if (problem) throw problem;
    }
    return this.ir;
  }
}

/** Everything wrong with a row, in the order Postgres checks it: values, uniqueness, links. */
function rowProblems(ir: CanonicalIR, keys: ForeignKey[], entity: Entity, row: Row): RequestError[] {
  const problems: RequestError[] = [];
  for (const field of entity.fields) {
    const value = row[field.name];
    if (value === null || value === undefined) {
      if (!field.nullable) {
        problems.push(new RequestError(400, 'INVALID_FIELDS', `${entity.name}.${field.name} is required.`, [{ field: field.name, message: 'is required' }]));
      }
      continue;
    }
    const values = ir.enums.find((e) => e.name === field.enumName)?.values;
    const parsed = parseValue({ type: field.type, values }, value);
    if (!parsed.ok) {
      problems.push(new RequestError(400, 'INVALID_FIELDS', `${entity.name}.${field.name} ${parsed.message}.`, [{ field: field.name, message: parsed.message }]));
    }
  }
  for (const columns of uniqueSets(entity)) {
    const own = tuple(row, columns);
    if (own !== null && entity.seedData!.some((other) => other !== row && tuple(other, columns) === own)) {
      problems.push(conflict('CONFLICT', `Another "${entity.name}" row already has this ${list(columns)}.`, columns.map((field) => ({ field, message: 'must be unique' }))));
    }
  }
  for (const key of keys.filter((k) => k.child === entity.name)) {
    const own = tuple(row, key.childColumns);
    const parents = findEntity(ir, key.parent)?.seedData ?? [];
    if (own !== null && !parents.some((parent) => tuple(parent, key.parentColumns) === own)) {
      problems.push(conflict('FOREIGN_KEY', `No "${key.parent}" row has this ${list(key.childColumns)}.`, key.childColumns.map((field) => ({ field, message: `does not exist in ${key.parent}` }))));
    }
  }
  return problems;
}

/** Adds a row. Missing columns get their default, or null. */
export function insertRow(ir: CanonicalIR, table: string, values: Row, env = systemEnvironment): { ir: CanonicalIR; row: Row } {
  const statement = new Statement(ir);
  const row = statement.insert(table, values, env);
  return { ir: statement.finish(), row };
}

export function updateRow(ir: CanonicalIR, table: string, index: number, patch: Row): { ir: CanonicalIR; row: Row } {
  const statement = new Statement(ir);
  const row = statement.row(table, index);
  statement.update(table, [[row, patch]]);
  return { ir: statement.finish(), row };
}

/** Deletes rows by position. `cascaded` counts the rows removed in other tables or along links. */
export function deleteRows(ir: CanonicalIR, table: string, indexes: number[]): { ir: CanonicalIR; cascaded: number } {
  const statement = new Statement(ir);
  const rows = indexes.map((index) => statement.row(table, index));
  statement.remove(table, rows);
  return { ir: statement.finish(), cascaded: statement.affected - rows.length };
}

export interface RowIssue {
  table: string;
  row: number;
  columns: string[];
  message: string;
}

/** Rows that Postgres would not accept, for example after a schema change. */
export function findRowIssues(ir: CanonicalIR): RowIssue[] {
  const keys = foreignKeysOf(ir);
  return ir.entities.flatMap((entity) => {
    const checked = { ...entity, seedData: entity.seedData ?? [] };
    return checked.seedData.flatMap((row, index) =>
      rowProblems(ir, keys, checked, row).map((problem) => ({
        table: entity.name,
        row: index,
        columns: problem.issues.map((i) => i.field),
        message: problem.message,
      }))
    );
  });
}
