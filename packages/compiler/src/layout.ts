import {
  defaultFunction,
  findField,
  foreignKeysOf,
  hasStoredDefault,
  isAutoIncrement,
  isGeneratedUuid,
  primaryKeyOf,
  uniqueName,
  type CanonicalIR,
  type Entity,
  type Field,
  type ForeignKey,
} from '@zero-dollar/ir-core';

/**
 * The physical database: every type, default and constraint name, decided once.
 * The Prisma schema and the SQL are both written from this, so they always agree.
 */
export interface Layout {
  enums: { name: string; values: string[] }[];
  tables: TableLayout[];
  foreignKeys: ForeignKeyLayout[];
}

export type ColumnDefault =
  | { kind: 'now' }
  | { kind: 'uuid' }
  | { kind: 'autoincrement' }
  | { kind: 'literal'; value: string | number | boolean };

export interface ColumnLayout {
  field: Field;
  name: string;
  /** Without quotes for built-in types, with quotes for enums. */
  sqlType: string;
  nullable: boolean;
  default?: ColumnDefault;
}

export interface TableLayout {
  entity: Entity;
  name: string;
  columns: ColumnLayout[];
  primaryKey: { name: string; columns: string[] };
  uniques: { name: string; columns: string[] }[];
  indexes: { name: string; columns: string[]; type: 'BTree' | 'Hash' | 'GIN' }[];
}

export interface ForeignKeyLayout extends ForeignKey {
  name: string;
}

const POSTGRES_NAME_LIMIT = 63;

/** Prisma's naming scheme, with a hash when the name would be cut off and could collide. */
export function constraintName(table: string, columns: string[], suffix: string): string {
  const full = [table, ...columns, suffix].join('_');
  if (full.length <= POSTGRES_NAME_LIMIT) return full;
  let hash = 2166136261;
  for (const char of full) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const tail = `_${(hash >>> 0).toString(36)}_${suffix}`;
  return full.slice(0, POSTGRES_NAME_LIMIT - tail.length) + tail;
}

export const SQL_TYPES: Record<Field['type'], string> = {
  string: 'TEXT',
  integer: 'INTEGER',
  number: 'DECIMAL(65,30)',
  boolean: 'BOOLEAN',
  uuid: 'UUID',
  datetime: 'TIMESTAMPTZ(3)',
  json: 'JSONB',
};

function columnDefault(ir: CanonicalIR, entity: Entity, field: Field): ColumnDefault | undefined {
  if (hasStoredDefault(field)) {
    const fn = defaultFunction(field);
    return fn ? { kind: fn } : { kind: 'literal', value: field.defaultValue as string | number | boolean };
  }
  if (isGeneratedUuid(ir, entity, field)) return { kind: 'uuid' };
  if (isAutoIncrement(ir, entity, field)) return { kind: 'autoincrement' };
  return undefined;
}

export function layoutOf(ir: CanonicalIR): Layout {
  // Tables, indexes and unique constraints share one set of names in Postgres.
  const taken = new Set(ir.entities.map((e) => e.name));
  const name = (wanted: string) => {
    const free = uniqueName(wanted, taken);
    taken.add(free);
    return free;
  };
  // Names the user chose come first, so generated ones move out of their way.
  ir.entities.forEach((e) => e.indexes?.forEach((index) => index.name && taken.add(index.name)));

  const tables = ir.entities.map((entity): TableLayout => {
    const key = primaryKeyOf(entity);
    const table: TableLayout = {
      entity,
      name: entity.name,
      columns: entity.fields.map((field) => ({
        field,
        name: field.name,
        sqlType: field.enumName ? `"${field.enumName}"` : SQL_TYPES[field.type],
        nullable: field.nullable,
        default: columnDefault(ir, entity, field),
      })),
      primaryKey: { name: name(constraintName(entity.name, [], 'pkey')), columns: key },
      uniques: [],
      indexes: [],
    };
    const covered = new Set<string>();
    if (key.length === 1) covered.add(key[0]);
    const addUnique = (columns: string[], chosen?: string) => {
      if (covered.has(columns.join('+'))) return;
      covered.add(columns.join('+'));
      table.uniques.push({ name: chosen ?? name(constraintName(entity.name, columns, 'key')), columns });
    };
    entity.fields.filter((f) => f.unique).forEach((f) => addUnique([f.name]));
    for (const index of entity.indexes ?? []) {
      if (index.unique) addUnique(index.fields, index.name);
      else {
        table.indexes.push({
          name: index.name ?? name(constraintName(entity.name, index.fields, 'idx')),
          columns: index.fields,
          type: (index.type ?? 'BTree') as 'BTree' | 'Hash' | 'GIN',
        });
      }
    }
    return table;
  });

  // Postgres does not index foreign keys itself, and every delete of a parent row looks them up.
  const foreignKeys = foreignKeysOf(ir).map((source): ForeignKeyLayout => {
    const child = tables.find((t) => t.name === source.child)!;
    const key = inUniqueOrder(source, child);
    const leads = (columns: string[]) => key.childColumns.every((c, i) => columns[i] === c);
    const indexed =
      leads(child.primaryKey.columns) ||
      child.uniques.some((u) => leads(u.columns)) ||
      child.indexes.some((i) => i.type === 'BTree' && leads(i.columns));
    if (!indexed) {
      child.indexes.push({ name: name(constraintName(key.child, key.childColumns, 'idx')), columns: key.childColumns, type: 'BTree' });
    }
    return { ...key, name: constraintName(key.child, key.childColumns, 'fkey') };
  });

  return { enums: ir.enums.map((e) => ({ name: e.name, values: e.values })), tables, foreignKeys };
}

/**
 * Prisma accepts a one-to-one link only when its columns are listed in the same order as
 * the key that makes them unique.
 */
function inUniqueOrder(key: ForeignKey, child: TableLayout): ForeignKey {
  if (key.type !== 'ONE_TO_ONE') return key;
  const order = [child.primaryKey.columns, ...child.uniques.map((u) => u.columns)].find(
    (set) => set.length === key.childColumns.length && set.every((c) => key.childColumns.includes(c))
  );
  if (!order) return key;
  return {
    ...key,
    childColumns: order,
    parentColumns: order.map((c) => key.parentColumns[key.childColumns.indexOf(c)]),
  };
}

export const isOptionalLink = (layout: Layout, key: ForeignKey): boolean => {
  const child = layout.tables.find((t) => t.name === key.child)!.entity;
  return key.childColumns.some((c) => findField(child, c)!.nullable);
};

/** A number written out in full. Neither Prisma nor SQL accepts `1e+21` everywhere. */
export function plainNumber(value: number): string {
  const text = String(value);
  if (!/e/i.test(text)) return text;
  const [mantissa, exponent] = text.toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.replace('-', '').split('.');
  const shift = Number(exponent);
  const digits = whole + fraction;
  const point = whole.length + shift;
  const sign = value < 0 ? '-' : '';
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  return point >= digits.length
    ? `${sign}${digits}${'0'.repeat(point - digits.length)}`
    : `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}
