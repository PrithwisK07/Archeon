import { parseText } from './contract';
import { snakeName, uniqueName } from './names';
import {
  addJoinTable,
  completeRelation,
  findEntity,
  findField,
  foreignKeysOf,
  isPrimaryKey,
  isUniqueKey,
  orientRelation,
  primaryKeyOf,
} from './relations';
import { HTTP_METHODS, type CanonicalIR, type Field, type Relation } from './schema';

export const EMPTY_IR: CanonicalIR = {
  config: { framework: 'express', database: 'postgresql', authProviders: ['jwt'] },
  entities: [],
  relations: [],
  enums: [],
  endpoints: [],
  customSql: [],
  notes: [],
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Gives every table, column and relation an ID that survives renames. Same input, same IDs. */
export function assignIds(ir: CanonicalIR): void {
  const tableIds = ir.entities.flatMap((e) => (e.id ? [e.id] : []));
  for (const entity of ir.entities) {
    if (!entity.id) {
      entity.id = uniqueName(`t_${snakeName(entity.name)}`, tableIds);
      tableIds.push(entity.id);
    }
    const fieldIds = entity.fields.flatMap((f) => (f.id ? [f.id] : []));
    for (const field of entity.fields) {
      if (field.id) continue;
      field.id = uniqueName(`c_${snakeName(field.name)}`, fieldIds);
      fieldIds.push(field.id);
    }
  }
  const relationIds = ir.relations.flatMap((r) => (r.id ? [r.id] : []));
  for (const rel of ir.relations) {
    if (rel.id) continue;
    rel.id = uniqueName(`r_${snakeName(rel.targetEntity)}_${snakeName(rel.targetField ?? 'x')}`, relationIds);
    relationIds.push(rel.id);
  }
}

/** Stores text defaults such as "5" or "true" in the column's own type. */
export function normalizeDefault(field: Field): void {
  if (field.defaultValue === null || field.defaultValue === '') delete field.defaultValue;
  if (field.defaultValue === undefined) return;
  if (field.type === 'string') {
    field.defaultValue = String(field.defaultValue);
    return;
  }
  if (typeof field.defaultValue !== 'string') return;
  const text = field.defaultValue.trim();
  if (field.type === 'datetime' && /^(now\(\)|current_timestamp)$/i.test(text)) {
    field.defaultValue = 'now()';
  } else if (field.type === 'uuid' && /^(uuid|gen_random_uuid|uuid_generate_v4)\(\)$/i.test(text)) {
    field.defaultValue = 'uuid()';
  } else if (field.type !== 'json') {
    const parsed = parseText({ type: field.type }, text);
    if (parsed.ok) field.defaultValue = parsed.value as string | number | boolean;
  }
}

/**
 * Brings relations into their final form: fixed direction, both columns named, many-to-many
 * as join tables, one constraint per foreign key, and one-to-one columns marked unique.
 */
export function normalizeRelations(ir: CanonicalIR): string[] {
  const notes: string[] = [];

  for (const rel of ir.relations.filter((r) => r.type === 'MANY_TO_MANY')) {
    const join = addJoinTable(ir, rel);
    if (join) notes.push(`Added join table "${join}" for the many-to-many relation between ${rel.sourceEntity} and ${rel.targetEntity}.`);
  }
  ir.relations = ir.relations
    .filter((rel) => rel.type !== 'MANY_TO_MANY')
    .map((rel) => orientRelation(ir, rel))
    .flatMap((rel) => {
      const columnsBefore = findEntity(ir, rel.targetEntity)?.fields.length;
      const completed = completeRelation(ir, rel);
      const child = findEntity(ir, rel.targetEntity);
      if (child && columnsBefore !== child.fields.length) {
        const added = child.fields.slice(columnsBefore).map((f) => f.name);
        notes.push(`Added ${rel.targetEntity}.${added.join(', ')} to hold the link to ${rel.sourceEntity}.`);
      }
      return completed;
    });

  assignConstraints(ir);
  notes.push(...completeCompositeKeys(ir));

  for (const fk of foreignKeysOf(ir)) {
    const child = findEntity(ir, fk.child);
    if (fk.type !== 'ONE_TO_ONE' || !child || isUniqueKey(child, fk.childColumns)) continue;
    if (fk.childColumns.length === 1) {
      const field = findField(child, fk.childColumns[0]);
      if (field) field.unique = true;
    } else {
      child.indexes = [...(child.indexes ?? []), { fields: fk.childColumns, unique: true }];
    }
  }
  return notes;
}

/** A link to one column of a composite key is extended to the whole key, adding columns if needed. */
function completeCompositeKeys(ir: CanonicalIR): string[] {
  const notes: string[] = [];
  for (const fk of foreignKeysOf(ir)) {
    const parent = findEntity(ir, fk.parent);
    const child = findEntity(ir, fk.child);
    if (!parent || !child || isUniqueKey(parent, fk.parentColumns)) continue;
    const key = primaryKeyOf(parent);
    if (!fk.parentColumns.every((column) => key.includes(column))) continue;

    const member = ir.relations.find((r) => r.constraint === fk.constraint)!;
    for (const column of key.filter((c) => !fk.parentColumns.includes(c))) {
      const { id: _id, targetField: _target, ...rest } = member;
      const [added] = completeRelation(ir, { ...rest, sourceField: column });
      ir.relations.push(added);
      notes.push(`${fk.child}.${added.targetField} now links to ${fk.parent}.${column}, which is part of the same key.`);
    }
  }
  return notes;
}

/**
 * Decides which column pairs belong to one foreign key. Only columns of the same composite
 * key are grouped. Two links to the same table (billing and shipping address) stay separate.
 */
function assignConstraints(ir: CanonicalIR): void {
  const taken = new Set(ir.relations.flatMap((r) => (r.constraint ? [r.constraint] : [])));
  for (const rel of ir.relations) {
    if (rel.constraint || !rel.sourceField || !rel.targetField) continue;
    const parent = findEntity(ir, rel.sourceEntity);
    const key = parent ? primaryKeyOf(parent) : [];
    const composite =
      parent && key.length > 1 && key.includes(rel.sourceField) && !isUniqueKey(parent, [rel.sourceField]);
    const open = composite
      ? foreignKeysOf(ir).find(
          (fk) =>
            taken.has(fk.constraint) &&
            fk.parent === rel.sourceEntity &&
            fk.child === rel.targetEntity &&
            fk.type === rel.type &&
            fk.parentColumns.every((c) => key.includes(c)) &&
            !fk.parentColumns.includes(rel.sourceField!)
        )
      : undefined;
    rel.constraint = open?.constraint ?? uniqueName(`${rel.targetEntity}.${rel.targetField}`, taken);
    taken.add(rel.constraint);
  }
}

/**
 * Converts any saved project, including ones from older versions, to the canonical form.
 * It repairs what has one clear answer and reports it. Anything else is left for
 * `validateIR` to report. Normalising twice gives the same result as once.
 */
export function normalizeIR(raw: Partial<CanonicalIR> | null | undefined): {
  ir: CanonicalIR;
  changes: string[];
} {
  const changes: string[] = [];
  const ir: CanonicalIR = { ...clone(EMPTY_IR), ...clone(raw ?? {}) };
  ir.config = clone(EMPTY_IR.config);
  for (const part of ['entities', 'relations', 'enums', 'endpoints', 'customSql', 'notes'] as const) {
    if (!Array.isArray(ir[part])) (ir as Record<string, unknown>)[part] = [];
  }

  for (const entity of ir.entities) {
    entity.fields ??= [];
    const legacyKey = entity.primaryKey ?? [];
    delete entity.primaryKey;
    const flagged = entity.fields.some((f) => f.isPrimaryKey);
    for (const field of entity.fields) {
      field.nullable ??= false;
      field.unique ??= false;
      field.isPrimaryKey = flagged
        ? field.isPrimaryKey === true
        : legacyKey.length > 0
          ? legacyKey.includes(field.name)
          : isPrimaryKey(field);
      delete (field as Record<string, unknown>).permissions;
      if (field.type === 'json') field.unique = false;
      normalizeDefault(field);
    }
    if (primaryKeyOf(entity).length === 0) {
      // Older versions removed the key from `id` when two ids were connected.
      const id = findField(entity, 'id');
      if (id) {
        id.isPrimaryKey = true;
        changes.push(`Restored "id" as the primary key of "${entity.name}".`);
      }
    }
    entity.fields.forEach((f) => {
      if (f.isPrimaryKey) f.nullable = false;
    });
    entity.indexes = (entity.indexes ?? []).filter((index) => index.fields?.length > 0);
  }
  assignIds(ir);

  const before = ir.relations.length;
  const seen = new Set<string>();
  ir.relations = ir.relations.filter((rel) => {
    const source = findEntity(ir, rel.sourceEntity);
    const target = findEntity(ir, rel.targetEntity);
    if (!source || !target) return false;
    if (rel.sourceField && !findField(source, rel.sourceField)) return false;
    if (rel.targetField && !findField(target, rel.targetField)) return false;
    const o = orientRelation(ir, rel);
    const signature = [o.sourceEntity, o.sourceField, o.targetEntity, o.targetField].join('.');
    if (rel.sourceField && rel.targetField && seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
  if (ir.relations.length < before) {
    changes.push(`Removed ${before - ir.relations.length} relation(s) that were duplicates or pointed at something missing.`);
  }
  changes.push(...normalizeRelations(ir));

  // Decimal keys were exported as integers, so that is what they are.
  for (const entity of ir.entities) {
    for (const field of entity.fields) {
      if (field.isPrimaryKey && field.type === 'number') {
        changes.push(`Changed ${entity.name}.${field.name} to a whole number, because it is a key.`);
        setFieldType(ir, entity.name, field.name, 'integer');
      }
    }
  }
  ir.endpoints = ir.endpoints.filter((e) => (HTTP_METHODS as readonly string[]).includes(e.method));
  for (const endpoint of ir.endpoints) {
    endpoint.middlewares = (endpoint.middlewares ?? []).filter((m) => m === 'auth' || m === 'public');
  }
  assignIds(ir);
  return { ir, changes };
}

/** Changes a column's type, and that of every foreign key column that copies its value. */
export function setFieldType(ir: CanonicalIR, table: string, column: string, type: Field['type']): string[] {
  const changed: string[] = [];
  const queue: [string, string][] = [[table, column]];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const [t, c] = queue.shift()!;
    if (visited.has(`${t}.${c}`)) continue;
    visited.add(`${t}.${c}`);
    const field = findField(findEntity(ir, t), c);
    if (!field) continue;
    if (field.type !== type) {
      field.type = type;
      if (type !== 'string') delete field.enumName;
      changed.push(`${t}.${c}`);
    }
    ir.relations.forEach((rel: Relation) => {
      if (rel.sourceEntity === t && rel.sourceField === c && rel.targetField) {
        queue.push([rel.targetEntity, rel.targetField]);
      }
    });
  }
  return changed;
}
