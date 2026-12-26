import { parseValue } from './contract';
import { MAX_NAME_LENGTH, NAME_PATTERN, RESERVED_TYPE_NAMES } from './names';
import { hasStoredDefault } from './policy';
import { findEntity, findField, foreignKeysOf, isUniqueKey, primaryKeyOf, type ForeignKey } from './relations';
import type { CanonicalIR, Entity, Field } from './schema';

export interface SchemaIssue {
  /** Stays the same while the problem exists, so new problems can be told from old ones. */
  key: string;
  message: string;
}

export class SchemaRuleError extends Error {
  constructor(readonly issues: SchemaIssue[]) {
    super(issues.map((issue) => issue.message).join('\n'));
    this.name = 'SchemaRuleError';
  }
}

const list = (columns: string[]) => columns.join(', ');

/**
 * Every rule a schema must meet to be generated. If this returns nothing, the export
 * is valid Prisma and valid PostgreSQL; the generator tests check that claim.
 */
export function validateIR(ir: CanonicalIR): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const add = (key: string, message: string) => issues.push({ key, message });

  // Tables and enums share one set of names in Prisma.
  const typeNames = new Map<string, string>();
  const checkTypeName = (kind: 'Table' | 'Enum', name: string, id: string) => {
    if (!NAME_PATTERN.test(name) || name.length > MAX_NAME_LENGTH) {
      add(`name:${id}`, `${kind} name "${name}" must start with a letter, use only letters, digits and underscores, and be at most ${MAX_NAME_LENGTH} characters.`);
    } else if (RESERVED_TYPE_NAMES.has(name)) {
      add(`reserved:${id}`, `"${name}" is reserved by Prisma. Choose another ${kind.toLowerCase()} name, such as "${name}s" or "App${name}".`);
    }
    const clash = typeNames.get(name.toLowerCase());
    if (clash) add(`duplicate:${id}`, `"${name}" has the same name as ${clash}. Names must differ by more than upper and lower case.`);
    typeNames.set(name.toLowerCase(), `${kind.toLowerCase()} "${name}"`);
  };

  ir.enums.forEach((e) => {
    checkTypeName('Enum', e.name, `enum:${e.name}`);
    if (new Set(e.values).size !== e.values.length) add(`enum-values:${e.name}`, `Enum "${e.name}" lists a value more than once.`);
    if (e.values.length === 0) add(`enum-values:${e.name}`, `Enum "${e.name}" needs at least one value.`);
  });

  const indexNames = new Set<string>();
  for (const entity of ir.entities) {
    const eid = entity.id ?? entity.name;
    checkTypeName('Table', entity.name, `table:${eid}`);
    validateFields(ir, entity, eid, add);
    validateIndexes(entity, eid, indexNames, add);
  }

  validateRelations(ir, add);
  validateEndpoints(ir, add);

  const sqlNames = new Set<string>();
  for (const snippet of ir.customSql ?? []) {
    if (sqlNames.has(snippet.name.toLowerCase())) add(`sql-name:${snippet.id}`, `Two SQL routines are named "${snippet.name}".`);
    sqlNames.add(snippet.name.toLowerCase());
    if (snippet.targetEntity && !findEntity(ir, snippet.targetEntity)) {
      add(`sql-target:${snippet.id}`, `SQL routine "${snippet.name}" belongs to table "${snippet.targetEntity}", which does not exist.`);
    }
  }
  return issues;
}

type Add = (key: string, message: string) => void;

function validateFields(ir: CanonicalIR, entity: Entity, eid: string, add: Add) {
  const names = new Set<string>();
  for (const field of entity.fields) {
    const fid = `${eid}.${field.id ?? field.name}`;
    const label = `${entity.name}.${field.name}`;
    if (!NAME_PATTERN.test(field.name) || field.name.length > MAX_NAME_LENGTH) {
      add(`name:${fid}`, `Column name "${label}" must start with a letter and use only letters, digits and underscores.`);
    }
    if (names.has(field.name.toLowerCase())) add(`duplicate:${fid}`, `Table "${entity.name}" has two columns named "${field.name}".`);
    names.add(field.name.toLowerCase());

    if (field.isPrimaryKey) {
      if (field.nullable) add(`pk-null:${fid}`, `Primary key "${label}" cannot be nullable.`);
      if (!['string', 'uuid', 'integer'].includes(field.type)) {
        add(`pk-type:${fid}`, `Primary key "${label}" cannot be of type ${field.type}. Use uuid, integer or string.`);
      }
    }
    if (field.unique && (field.type === 'boolean' || field.type === 'json')) {
      add(`unique-type:${fid}`, `"${label}" is ${field.type}, so it cannot be unique.`);
    }
    if (field.enumName) {
      if (field.type !== 'string') add(`enum-type:${fid}`, `"${label}" must be a string to use enum "${field.enumName}".`);
      if (!ir.enums.some((e) => e.name === field.enumName)) add(`enum-missing:${fid}`, `"${label}" uses enum "${field.enumName}", which does not exist.`);
    }
    const problem = defaultValueProblem(ir, field);
    if (problem) add(`default:${fid}`, `The default of "${label}" ${problem}.`);
  }
  if (primaryKeyOf(entity).length === 0) add(`pk-none:${eid}`, `Table "${entity.name}" needs a primary key.`);
}

/** The literal a default stands for, or null for `now()` and `uuid()`. */
export function defaultFunction(field: Pick<Field, 'type' | 'defaultValue'>): 'now' | 'uuid' | null {
  if (field.type === 'datetime' && field.defaultValue === 'now()') return 'now';
  if (field.type === 'uuid' && field.defaultValue === 'uuid()') return 'uuid';
  return null;
}

function defaultValueProblem(ir: CanonicalIR, field: Field): string | null {
  if (!hasStoredDefault(field) || defaultFunction(field)) return null;
  if (field.type === 'json') {
    try {
      return typeof field.defaultValue === 'string' && JSON.parse(field.defaultValue) !== null
        ? null
        : 'must be JSON text such as {}';
    } catch {
      return 'must be valid JSON such as {}';
    }
  }
  const values = ir.enums.find((e) => e.name === field.enumName)?.values;
  const parsed = parseValue({ type: field.type, values }, field.defaultValue);
  if (parsed.ok) return null;
  if (field.type === 'datetime') return `${parsed.message}, or now()`;
  if (field.type === 'uuid') return `${parsed.message}, or uuid()`;
  return parsed.message;
}

function validateIndexes(entity: Entity, eid: string, indexNames: Set<string>, add: Add) {
  const seen = new Set<string>();
  (entity.indexes ?? []).forEach((index) => {
    const columns = index.fields;
    const key = `index:${eid}:${index.name ?? columns.join('+')}`;
    const label = `index on ${entity.name} (${list(columns)})`;
    if (columns.length === 0) return add(key, `An index on "${entity.name}" has no columns.`);
    const missing = columns.filter((c) => !findField(entity, c));
    if (missing.length > 0) return add(key, `The ${label} uses ${list(missing)}, which does not exist.`);
    if (new Set(columns).size !== columns.length) return add(key, `The ${label} lists a column twice.`);

    const signature = `${index.unique ? 'u' : 'i'}:${index.type ?? 'BTree'}:${columns.join('+')}`;
    if (seen.has(signature)) return add(key, `The ${label} is defined twice.`);
    seen.add(signature);

    if (index.name) {
      // Postgres index names are shared by the whole database schema, not just the table.
      if (indexNames.has(index.name)) add(`${key}:name`, `Two indexes are named "${index.name}".`);
      indexNames.add(index.name);
    }
    const types = columns.map((c) => findField(entity, c)!.type);
    const type = index.type ?? 'BTree';
    if (type !== 'BTree' && index.unique) return add(key, `The ${label} must be BTree to be unique.`);
    if (type === 'BTree' && types.includes('json')) return add(key, `The ${label} includes a json column. Use a GIN index for it.`);
    if (type === 'Hash' && (columns.length > 1 || types.includes('json'))) return add(key, `The ${label} is Hash, which needs exactly one column that is not json.`);
    if (type === 'GIN' && types.some((t) => t !== 'json')) return add(key, `The ${label} is GIN, which only works on json columns here.`);
    if (type === 'GiST') return add(key, `The ${label} is GiST, which needs a PostgreSQL extension that is not set up. Use BTree or GIN.`);
  });
}

function validateRelations(ir: CanonicalIR, add: Add) {
  for (const rel of ir.relations) {
    const key = `relation:${rel.id ?? `${rel.sourceEntity}.${rel.sourceField}>${rel.targetEntity}.${rel.targetField}`}`;
    const parent = findEntity(ir, rel.sourceEntity);
    const child = findEntity(ir, rel.targetEntity);
    if (!parent || !child) add(key, `The relation ${rel.sourceEntity} → ${rel.targetEntity} connects a table that does not exist.`);
    else if (!rel.sourceField || !rel.targetField || rel.type === 'MANY_TO_MANY') {
      add(key, `The relation ${rel.sourceEntity} → ${rel.targetEntity} does not say which columns it uses.`);
    } else if (!findField(parent, rel.sourceField) || !findField(child, rel.targetField)) {
      add(key, `The relation ${rel.sourceEntity}.${rel.sourceField} → ${rel.targetEntity}.${rel.targetField} uses a column that does not exist.`);
    }
  }

  const tablesOf = new Map<string, string>();
  for (const rel of ir.relations) {
    const tables = `${rel.sourceEntity} → ${rel.targetEntity}`;
    const first = tablesOf.get(rel.constraint ?? '');
    if (rel.constraint && first && first !== tables) {
      add(`fk:${rel.constraint}:mixed`, `The relations ${first} and ${tables} share an ID. Remove one and add it again.`);
    }
    if (rel.constraint) tablesOf.set(rel.constraint, tables);
  }

  const byColumns = new Map<string, ForeignKey>();
  for (const fk of foreignKeysOf(ir)) {
    const parent = findEntity(ir, fk.parent);
    const child = findEntity(ir, fk.child);
    const parentFields = fk.parentColumns.map((c) => findField(parent, c));
    const childFields = fk.childColumns.map((c) => findField(child, c));
    if (!parent || !child || parentFields.includes(undefined) || childFields.includes(undefined)) continue;

    const key = `fk:${fk.constraint}`;
    const label = `${fk.child} (${list(fk.childColumns)}) → ${fk.parent} (${list(fk.parentColumns)})`;

    fk.childColumns.forEach((column, i) => {
      const [from, to] = [childFields[i]!, parentFields[i]!];
      if (from.type !== to.type) {
        add(`${key}:type`, `${fk.child}.${column} is ${from.type} but ${fk.parent}.${fk.parentColumns[i]} is ${to.type}. A foreign key must have the same type.`);
      }
      if ((from.enumName ?? null) !== (to.enumName ?? null)) add(`${key}:enum`, `${label} joins columns that use different enums.`);
      if (fk.parent === fk.child && column === fk.parentColumns[i]) add(`${key}:self`, `${fk.child}.${column} cannot reference itself.`);
    });
    if (new Set(fk.childColumns).size !== fk.childColumns.length) add(`${key}:repeat`, `${label} uses the same column twice.`);

    if (!isUniqueKey(parent, fk.parentColumns)) {
      const pk = primaryKeyOf(parent);
      const missing = pk.filter((c) => !fk.parentColumns.includes(c));
      add(
        `${key}:target`,
        pk.length > 1 && fk.parentColumns.every((c) => pk.includes(c))
          ? `${label} is incomplete. The key of ${fk.parent} also includes ${list(missing)}.`
          : `${label} must reference the primary key or a unique column of ${fk.parent}.`
      );
    }
    const signature = `${fk.child}:${[...fk.childColumns].sort().join('+')}`;
    const other = byColumns.get(signature);
    if (other) add(`${key}:shared`, `${fk.child} (${list(fk.childColumns)}) already references ${other.parent}. Use a separate column for ${fk.parent}.`);
    byColumns.set(signature, fk);

    if (fk.type === 'ONE_TO_ONE' && !isUniqueKey(child, fk.childColumns)) {
      add(`${key}:one`, `${label} is one-to-one, so ${list(fk.childColumns)} must be unique.`);
    }
    for (const [rule, when] of [[fk.onDelete, 'deleted'], [fk.onUpdate, 'updated']] as const) {
      const fixed = childFields.filter((f) => !f!.nullable).map((f) => f!.name);
      if (rule === 'SET NULL' && fixed.length > 0) {
        add(`${key}:null:${when}`, `${label} cannot use SET NULL when ${when}, because ${list(fixed)} is required.`);
      }
      const noDefault = childFields.filter((f) => !f!.nullable && !hasStoredDefault(f!)).map((f) => f!.name);
      if (rule === 'SET DEFAULT' && noDefault.length > 0) {
        add(`${key}:default:${when}`, `${label} cannot use SET DEFAULT when ${when}, because ${list(noDefault)} has no default.`);
      }
    }
  }
}

function validateEndpoints(ir: CanonicalIR, add: Add) {
  const seen = new Set<string>();
  for (const endpoint of ir.endpoints) {
    const label = `${endpoint.method} ${endpoint.path}`;
    const shape = `${endpoint.method} ${endpoint.path.replace(/:[^/]+/g, ':x').toLowerCase()}`;
    if (seen.has(shape)) add(`endpoint:${label}:duplicate`, `The endpoint ${label} is defined twice.`);
    seen.add(shape);
    if (/^\/(v1|health)(\/|$)/i.test(endpoint.path)) add(`endpoint:${label}:reserved`, `The endpoint ${label} clashes with a generated route. Use a path outside /v1 and /health.`);
    if (endpoint.targetEntity && !findEntity(ir, endpoint.targetEntity)) add(`endpoint:${label}:target`, `The endpoint ${label} refers to table "${endpoint.targetEntity}", which does not exist.`);
    if (endpoint.middlewares.includes('auth') && endpoint.middlewares.includes('public')) add(`endpoint:${label}:access`, `The endpoint ${label} cannot be both auth and public.`);
  }
}
