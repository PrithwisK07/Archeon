import type { CanonicalIR, CustomSqlSnippet } from '@zero-dollar/ir-core';
import {
  layoutOf,
  plainNumber,
  type ColumnLayout,
  type ForeignKeyLayout,
  type Layout,
  type TableLayout,
} from './layout';

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const cols = (columns: string[]) => columns.map(q).join(', ');
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

function defaultSql(column: ColumnLayout): string | null {
  const value = column.default;
  if (!value || value.kind === 'autoincrement') return null;
  if (value.kind === 'now') return 'CURRENT_TIMESTAMP';
  if (value.kind === 'uuid') return 'gen_random_uuid()';
  if (typeof value.value === 'number') return plainNumber(value.value);
  return typeof value.value === 'string' ? literal(value.value) : String(value.value);
}

function columnSql(column: ColumnLayout): string {
  const type = column.default?.kind === 'autoincrement' ? 'SERIAL' : column.sqlType;
  const value = defaultSql(column);
  return `${q(column.name)} ${type}${column.nullable ? '' : ' NOT NULL'}${value === null ? '' : ` DEFAULT ${value}`}`;
}

const createEnum = (e: Layout['enums'][number]) => `CREATE TYPE ${q(e.name)} AS ENUM (${e.values.map(literal).join(', ')});`;

const createTable = (table: TableLayout) =>
  `CREATE TABLE ${q(table.name)} (\n${[
    ...table.columns.map(columnSql),
    `CONSTRAINT ${q(table.primaryKey.name)} PRIMARY KEY (${cols(table.primaryKey.columns)})`,
  ]
    .map((line) => `    ${line}`)
    .join(',\n')}\n);`;

const createForeignKey = (key: ForeignKeyLayout) =>
  `ALTER TABLE ${q(key.child)} ADD CONSTRAINT ${q(key.name)} FOREIGN KEY (${cols(key.childColumns)}) ` +
  `REFERENCES ${q(key.parent)} (${cols(key.parentColumns)}) ON DELETE ${key.onDelete} ON UPDATE ${key.onUpdate};`;

/** Unique constraints and indexes of a table, by name. */
function indexesOf(table: TableLayout): Map<string, string> {
  return new Map([
    ...table.uniques.map((u): [string, string] => [u.name, `CREATE UNIQUE INDEX ${q(u.name)} ON ${q(table.name)} (${cols(u.columns)});`]),
    ...table.indexes.map((i): [string, string] => [
      i.name,
      `CREATE INDEX ${q(i.name)} ON ${q(table.name)}${i.type === 'BTree' ? '' : ` USING ${i.type.toUpperCase()}`} (${cols(i.columns)});`,
    ]),
  ]);
}

/** Index names by what they do, with columns as they are called after `rename`. */
function signatures(table: TableLayout, rename: (columns: string[]) => string[] | null): Map<string, string> {
  const result = new Map<string, string>();
  const add = (kind: string, columns: string[], name: string) =>
    // An index on a deleted column can never match, so its own name keeps it apart.
    result.set(`${kind}:${rename(columns)?.join('+') ?? `gone:${name}`}`, name);
  table.uniques.forEach((u) => add('unique', u.columns, u.name));
  table.indexes.forEach((i) => add(i.type, i.columns, i.name));
  return result;
}

/** Everything needed to create the database from nothing, in dependency order. */
export function createDatabaseSql(ir: CanonicalIR): string {
  const layout = layoutOf(ir);
  return join([
    ...layout.enums.map(createEnum),
    ...layout.tables.map(createTable),
    ...layout.tables.flatMap((t) => [...indexesOf(t).values()]),
    ...layout.foreignKeys.map(createForeignKey),
    ...customSqlOf(ir).map(snippetSql),
  ]);
}

const join = (statements: string[]) => (statements.length ? `${statements.join('\n\n')}\n` : '');

// Custom SQL --------------------------------------------------------------------

const customSqlOf = (ir: CanonicalIR): CustomSqlSnippet[] => ir.customSql ?? [];

function snippetSql(snippet: CustomSqlSnippet): string {
  const body = snippet.sql.trim();
  return `-- ${snippet.type}: ${snippet.name.replace(/\s+/g, ' ')}\n${body}${/;\s*$/.test(body) ? '' : ';'}`;
}

/** Blanks out comments, strings and function bodies, so only top-level SQL is matched. */
export function stripSqlBodies(sql: string): string {
  return sql.replace(
    /--[^\n]*|\/\*[\s\S]*?\*\/|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$|'(?:[^']|'')*'/g,
    (match) => (match.startsWith('-') || match.startsWith('/') ? ' ' : "''")
  );
}

export interface CreatedObject {
  kind: 'ROUTINE' | 'TRIGGER';
  name: string;
  /** The table a trigger is attached to. */
  table?: string;
}

/** The functions, procedures and triggers that some SQL creates, with names as written. */
export function createdObjects(sql: string): CreatedObject[] {
  const ident = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_]\w*)`;
  const name = `(${ident}(?:\\s*\\.\\s*${ident})?)`;
  const pattern = new RegExp(
    `\\bCREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:(FUNCTION|PROCEDURE)\\s+${name}|(?:CONSTRAINT\\s+)?TRIGGER\\s+(${ident})[\\s\\S]*?\\bON\\s+${name})`,
    'gi'
  );
  return [...stripSqlBodies(sql).matchAll(pattern)].map((m) =>
    m[1] ? { kind: 'ROUTINE', name: m[2] } : { kind: 'TRIGGER', name: m[3], table: m[4] }
  );
}

/**
 * Quoted names in some SQL that are not in the design. PostgreSQL only checks the names inside a
 * PL/pgSQL body when it runs, so without this a renamed table would break a trigger unnoticed.
 */
export function unknownNames(sql: string, ir: CanonicalIR): string[] {
  const code = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g, ' ');
  const unquote = (name: string) => name.replace(/^"|"$/g, '').replace(/""/g, '"');
  const own = [...createdObjects(sql).flatMap((o) => o.name.split('.')), ...[...code.matchAll(/\bAS\s+("(?:[^"]|"")+")/gi)].map((m) => m[1])];
  const known = new Set([
    'public',
    ...own.map((name) => unquote(name.trim())),
    ...ir.entities.flatMap((e) => [e.name, ...e.fields.map((f) => f.name)]),
    ...ir.enums.map((e) => e.name),
    ...customSqlOf(ir).flatMap((s) => [s.name, ...createdObjects(s.sql).map((o) => unquote(o.name))]),
  ]);
  const names = [...code.matchAll(/"(?:[^"]|"")+"/g)].map((m) => unquote(m[0]));
  return [...new Set(names)].filter((name) => !known.has(name));
}

const ROUTINE_WORDS = { TRIGGER: 'trigger', FUNCTION: 'function', STORED_PROCEDURE: 'procedure' } as const;

/**
 * Why some SQL can't be stored as this routine, or null. Migrations drop and recreate routines
 * by name, so the SQL may only create routines, one of which has the name shown in the editor.
 */
export function routineProblem(
  snippet: Pick<CustomSqlSnippet, 'id' | 'name' | 'type' | 'sql'>,
  others: readonly CustomSqlSnippet[] = []
): string | null {
  if (snippet.type === 'RAW_MIGRATION') return null;
  const word = ROUTINE_WORDS[snippet.type];
  const statements = stripSqlBodies(snippet.sql).split(';').map((s) => s.trim()).filter(Boolean);
  const other = statements.find(
    (s) => !/^(CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE|(CONSTRAINT\s+)?TRIGGER)|COMMENT\s+ON)\b/i.test(s)
  );
  if (other) return `A routine can only create functions, procedures and triggers, not run "${other.replace(/\s+/g, ' ').slice(0, 60)}".`;

  const plain = (name: string) => {
    const last = name.match(/"(?:[^"]|"")+"|[^".\s]+/g)?.at(-1) ?? name;
    return last.startsWith('"') ? last.slice(1, -1).replace(/""/g, '"') : last.toLowerCase();
  };
  const created = createdObjects(snippet.sql);
  const kind = snippet.type === 'TRIGGER' ? 'TRIGGER' : 'ROUTINE';
  // PostgreSQL folds unquoted names to lower case, so MyFunc and myfunc are the same routine.
  if (!created.some((o) => o.kind === kind && plain(o.name).toLowerCase() === snippet.name.toLowerCase())) {
    return `The SQL has to create a ${word} named "${snippet.name}".`;
  }
  if (snippet.type === 'STORED_PROCEDURE' && !/\bCREATE\s+(OR\s+REPLACE\s+)?PROCEDURE\b/i.test(stripSqlBodies(snippet.sql))) {
    return `The SQL has to create a procedure, not a function.`;
  }
  const key = (o: CreatedObject) => `${o.kind} ${plain(o.name)} ${o.table ? plain(o.table) : ''}`;
  const keys = new Set(created.map(key));
  const clash = others.find((o) => o.id !== snippet.id && createdObjects(o.sql).some((c) => keys.has(key(c))));
  return clash ? `"${clash.name}" already creates something with the same name.` : null;
}

function dropCustomSql(snippets: CustomSqlSnippet[]): string[] {
  const objects = snippets.filter((s) => s.type !== 'RAW_MIGRATION').flatMap((s) => createdObjects(s.sql));
  return [
    ...objects.filter((o) => o.kind === 'TRIGGER').map((o) => `DROP TRIGGER IF EXISTS ${o.name} ON ${o.table};`),
    ...objects.filter((o) => o.kind === 'ROUTINE').map((o) => `DROP ROUTINE IF EXISTS ${o.name} CASCADE;`),
  ];
}

// Migrations --------------------------------------------------------------------

export interface Migration {
  /** Empty when the databases are the same. */
  sql: string;
  /** Changes that delete data or that can fail on existing rows. */
  warnings: string[];
}

/**
 * The SQL that turns the database of `before` into the database of `after`, keeping rows.
 * Tables and columns are matched by ID, so a rename is a rename and not a drop and an add.
 */
export function migrateDatabaseSql(before: CanonicalIR, after: CanonicalIR): Migration {
  const old = layoutOf(before);
  const next = layoutOf(after);
  const warnings: string[] = [];

  const sameSnippet = (a: CustomSqlSnippet) =>
    customSqlOf(before).some((b) => b.id === a.id && b.sql === a.sql && b.type === a.type);
  const pairs = next.tables.flatMap((table) => {
    const previous = old.tables.find((t) => t.entity.id === table.entity.id);
    return previous ? [{ previous, table }] : [];
  });
  const removedTables = old.tables.filter((t) => !pairs.some((p) => p.previous === t));
  const addedTables = next.tables.filter((t) => !pairs.some((p) => p.table === t));

  // How each old name reads after the renames, so old constraints can be compared with new ones.
  const tableNames = new Map(pairs.map((p) => [p.previous.name, p.table.name]));
  const columnNames = new Map<string, Map<string, string>>();
  const columnPairs = pairs.map(({ previous, table }) => {
    const matched = table.columns.flatMap((column) => {
      const was = previous.columns.find((c) => c.field.id === column.field.id);
      return was ? [{ was, column }] : [];
    });
    columnNames.set(previous.name, new Map(matched.map((m) => [m.was.name, m.column.name])));
    return {
      previous,
      table,
      matched,
      added: table.columns.filter((c) => !matched.some((m) => m.column === c)),
      removed: previous.columns.filter((c) => !matched.some((m) => m.was === c)),
    };
  });
  /** An old column's current name, or null when the column is gone. */
  const now = (table: string, column: string) => columnNames.get(table)?.get(column) ?? null;
  const translate = (table: string, columns: string[]) => {
    const names = columns.map((c) => now(table, c));
    return names.includes(null) ? null : (names as string[]);
  };

  const changedEnums = next.enums.filter((e) => {
    const was = old.enums.find((o) => o.name === e.name);
    return was && was.values.join('\n') !== e.values.join('\n');
  });
  const enumChanged = (type: string) => changedEnums.some((e) => `"${e.name}"` === type);
  const retyped = new Set(
    columnPairs.flatMap(({ table, matched }) =>
      matched
        .filter(({ was, column }) => was.sqlType !== column.sqlType || enumChanged(column.sqlType))
        .map(({ column }) => `${table.name}.${column.name}`)
    )
  );

  const steps: string[] = [];

  const keyColumns = (table: TableLayout) =>
    translate(table.name, table.primaryKey.columns)?.join('+');
  /**
   * Whether every key that makes these parent columns unique is still there. Postgres ties a
   * foreign key to one of them, so if any goes, the link is dropped first and added back.
   */
  const stillUnique = (parentTable: string, columns: string[]) => {
    const pair = columnPairs.find((p) => p.previous.name === parentTable);
    if (!pair) return false;
    const own = [...columns].sort().join('+');
    const covers = (set: string[] | null) => set !== null && [...set].sort().join('+') === own;
    const { previous, table } = pair;
    const keyStays = !covers(translate(parentTable, previous.primaryKey.columns)) || covers(table.primaryKey.columns);
    const uniquesStay = previous.uniques
      .map((u) => translate(parentTable, u.columns))
      .filter(covers)
      .every((set) => table.uniques.some((u) => u.columns.join('+') === set!.join('+')));
    return keyStays && uniquesStay;
  };

  // 1. Foreign keys that change, or whose columns change type, go first.
  const nextKeys = new Map(next.foreignKeys.map((k) => [k.name, createForeignKey(k)]));
  const keptKeys = new Set<string>();
  const dropKeys = old.foreignKeys.flatMap((key) => {
    const childColumns = translate(key.child, key.childColumns);
    const parentColumns = translate(key.parent, key.parentColumns);
    const [child, parent] = [tableNames.get(key.child), tableNames.get(key.parent)];
    if (child && parent && childColumns && parentColumns) {
      const current = createForeignKey({ ...key, child, parent, childColumns, parentColumns });
      const touched =
        childColumns.some((c) => retyped.has(`${child}.${c}`)) || parentColumns.some((c) => retyped.has(`${parent}.${c}`)) ||
        !stillUnique(key.parent, parentColumns);
      if (!touched && nextKeys.get(key.name) === current) {
        keptKeys.add(key.name);
        return [];
      }
    }
    return [`ALTER TABLE ${q(key.child)} DROP CONSTRAINT ${q(key.name)};`];
  });
  steps.push(...dropKeys);

  // 2. Tables that are gone.
  for (const table of removedTables) {
    warnings.push(`Deletes table "${table.name}" and all of its rows.`);
    steps.push(`DROP TABLE ${q(table.name)};`);
  }

  // 3. Primary keys and indexes that change. One that only changes name is renamed in step 5,
  // because foreign keys depend on it.
  const createKeys: string[] = [];
  const createIndexes: string[] = [];
  const indexRenames: string[][] = [];
  for (const { previous, table } of columnPairs) {
    if (keyColumns(previous) === table.primaryKey.columns.join('+')) {
      indexRenames.push([previous.primaryKey.name, table.primaryKey.name]);
    } else {
      steps.push(`ALTER TABLE ${q(previous.name)} DROP CONSTRAINT ${q(previous.primaryKey.name)};`);
      createKeys.push(
        `ALTER TABLE ${q(table.name)} ADD CONSTRAINT ${q(table.primaryKey.name)} PRIMARY KEY (${cols(table.primaryKey.columns)});`
      );
      warnings.push(`Changes the primary key of "${table.name}". This fails if existing rows repeat the new key.`);
    }
    const wanted = signatures(table, (columns) => columns);
    for (const [signature, name] of signatures(previous, (columns) => translate(previous.name, columns))) {
      const kept = wanted.get(signature);
      wanted.delete(signature);
      if (kept) indexRenames.push([name, kept]);
      else steps.push(`DROP INDEX ${q(name)};`);
    }
    const definitions = indexesOf(table);
    createIndexes.push(...[...wanted.values()].map((name) => definitions.get(name)!));
  }

  // 4. Columns that are gone.
  for (const { previous, table, removed } of columnPairs) {
    for (const column of removed) {
      warnings.push(`Deletes column "${table.name}.${column.name}" and its values.`);
      steps.push(`ALTER TABLE ${q(previous.name)} DROP COLUMN ${q(column.name)};`);
    }
  }

  // 5. Renames. Names that swap places go through a temporary one.
  steps.push(
    ...renames(
      pairs.map((p) => [p.previous.name, p.table.name]),
      (from, to) => `ALTER TABLE ${q(from)} RENAME TO ${q(to)};`
    )
  );
  for (const { table, matched } of columnPairs) {
    steps.push(
      ...renames(
        matched.map((m) => [m.was.name, m.column.name]),
        (from, to) => `ALTER TABLE ${q(table.name)} RENAME COLUMN ${q(from)} TO ${q(to)};`
      )
    );
  }

  steps.push(...renames(indexRenames, (from, to) => `ALTER INDEX ${q(from)} RENAME TO ${q(to)};`));

  // 6. Enums. A changed enum is replaced, because Postgres cannot remove values from one.
  const retired: string[] = [];
  for (const e of next.enums) {
    if (changedEnums.includes(e)) {
      steps.push(`ALTER TYPE ${q(e.name)} RENAME TO ${q(`${e.name}__old`)};`);
      retired.push(`${e.name}__old`);
      const lost = old.enums.find((o) => o.name === e.name)!.values.filter((v) => !e.values.includes(v));
      if (lost.length > 0) warnings.push(`Removes ${lost.join(', ')} from enum "${e.name}". This fails if existing rows use ${lost.length === 1 ? 'it' : 'them'}.`);
    } else if (old.enums.some((o) => o.name === e.name)) continue;
    steps.push(createEnum(e));
  }
  retired.push(...old.enums.filter((o) => !next.enums.some((e) => e.name === o.name)).map((o) => o.name));

  // 7. New tables, then new and changed columns.
  steps.push(...addedTables.map(createTable));
  for (const { table, matched, added } of columnPairs) {
    const alter = `ALTER TABLE ${q(table.name)}`;
    for (const column of added) {
      steps.push(`${alter} ADD COLUMN ${columnSql(column)};`);
      if (!column.nullable && !column.default) warnings.push(`Adds required column "${table.name}.${column.name}" without a default. This fails if the table already has rows.`);
    }
    for (const { was, column } of matched) {
      const target = `${alter} ALTER COLUMN ${q(column.name)}`;
      const isRetyped = retyped.has(`${table.name}.${column.name}`);
      const [oldDefault, newDefault] = [defaultSql(was), defaultSql(column)];
      const [wasSerial, isSerial] = [was, column].map((c) => c.default?.kind === 'autoincrement');
      const replaceDefault = oldDefault !== newDefault || wasSerial !== isSerial || (isRetyped && (oldDefault !== null || wasSerial));

      if (replaceDefault && (oldDefault !== null || wasSerial)) steps.push(`${target} DROP DEFAULT;`);
      if (isRetyped) {
        // Decimals cast straight to integers; everything else converts through its text form.
        const via = was.sqlType.startsWith('DECIMAL') && column.sqlType === 'INTEGER' ? '' : '::TEXT';
        steps.push(`${target} TYPE ${column.sqlType} USING ${q(column.name)}${via}::${column.sqlType};`);
        if (was.sqlType !== column.sqlType) {
          warnings.push(`Converts "${table.name}.${column.name}" from ${was.sqlType} to ${column.sqlType}. ${via ? 'This fails if a value cannot be converted.' : 'Decimals are rounded.'}`);
        }
      }
      if (was.nullable !== column.nullable) {
        steps.push(`${target} ${column.nullable ? 'DROP' : 'SET'} NOT NULL;`);
        if (!column.nullable) warnings.push(`Makes "${table.name}.${column.name}" required. This fails if existing rows have no value.`);
      }
      if (replaceDefault && newDefault !== null) steps.push(`${target} SET DEFAULT ${newDefault};`);
      if (replaceDefault && isSerial) {
        const sequence = `${table.name}_${column.name}_seq`;
        steps.push(
          `CREATE SEQUENCE IF NOT EXISTS ${q(sequence)} OWNED BY ${q(table.name)}.${q(column.name)};`,
          `SELECT setval(${literal(q(sequence))}, COALESCE((SELECT MAX(${q(column.name)}) FROM ${q(table.name)}), 0) + 1, false);`,
          `${target} SET DEFAULT nextval(${literal(q(sequence))});`
        );
      }
    }
  }
  steps.push(...retired.map((name) => `DROP TYPE ${q(name)};`));

  // 8. Constraints, now that every column is in its final form.
  steps.push(...createKeys, ...createIndexes);
  steps.push(...addedTables.flatMap((t) => [...indexesOf(t).values()]));
  steps.push(...next.foreignKeys.filter((k) => !keptKeys.has(k.name)).map(createForeignKey));

  // 9. Routines and triggers are rebuilt around any change, since they may depend on it.
  const isRaw = (s: CustomSqlSnippet) => s.type === 'RAW_MIGRATION';
  const [oldCustom, newCustom] = [customSqlOf(before), customSqlOf(after)];
  const customChanged = newCustom.some((s) => !sameSnippet(s)) || oldCustom.some((s) => !newCustom.some((n) => n.id === s.id));
  if (steps.length > 0 || customChanged) {
    steps.unshift(...dropCustomSql(oldCustom));
    steps.push(...newCustom.filter((s) => !isRaw(s) || !sameSnippet(s)).map(snippetSql));
  }
  return { sql: join(steps), warnings };
}

function renames(pairs: string[][], statement: (from: string, to: string) => string): string[] {
  const changed = pairs.filter(([from, to]) => from !== to);
  const occupied = new Set(pairs.map(([from]) => from));
  const swapping = changed.some(([, to]) => occupied.has(to));
  if (!swapping) return changed.map(([from, to]) => statement(from, to));
  return [
    ...changed.map(([from], i) => statement(from, `archeon_tmp_${i}`)),
    ...changed.map(([, to], i) => statement(`archeon_tmp_${i}`, to)),
  ];
}
