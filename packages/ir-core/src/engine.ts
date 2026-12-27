import { parseValue } from './contract';
import { assignIds, normalizeDefault, normalizeRelations, setFieldType } from './normalize';
import { findEntity, findField, primaryKeyOf } from './relations';
import type { CanonicalIR, Entity, Field, Relation, SchemaAction } from './schema';
import { SchemaRuleError, defaultFunction, validateIR } from './validate';

export interface ApplyResult {
  ir: CanonicalIR;
  /** What happened beyond the literal request, such as an added join table. */
  notes: string[];
}

const reject = (message: string): never => {
  throw new SchemaRuleError([{ key: `action:${message}`, message }]);
};

const requireEntity = (ir: CanonicalIR, name: string): Entity =>
  findEntity(ir, name) ?? reject(`Table "${name}" does not exist.`);

const requireField = (entity: Entity, name: string): Field =>
  findField(entity, name) ?? reject(`Column "${entity.name}.${name}" does not exist.`);

/**
 * The only way a schema changes. The AI, the canvas and the inspector all go through here.
 *
 * All actions apply together or not at all. An action whose target is missing is an error,
 * never a silent success. The input is not modified, and the same input gives the same output.
 *
 * Problems that already existed do not block unrelated edits, so a broken project can be
 * repaired one step at a time. New problems are always refused.
 */
export function applyActions(current: CanonicalIR, actions: readonly SchemaAction[]): ApplyResult {
  if (actions.length === 0) return { ir: current, notes: [] };

  const ir: CanonicalIR = JSON.parse(JSON.stringify(current));
  const notes: string[] = [];

  // Relations go last, so they may use tables and columns created anywhere in the same batch.
  const isNewRelation = (a: SchemaAction) => a.action === 'ADD_RELATION';
  const ordered = [...actions.filter((a) => !isNewRelation(a)), ...actions.filter(isNewRelation)];
  for (const action of ordered) applyOne(ir, action, notes);

  notes.push(...normalizeRelations(ir));
  assignIds(ir);

  const known = new Set(validateIR(current).map((issue) => issue.key));
  const introduced = validateIR(ir).filter((issue) => !known.has(issue.key));
  if (introduced.length > 0) throw new SchemaRuleError(introduced);
  return { ir, notes };
}

function applyOne(ir: CanonicalIR, action: SchemaAction, notes: string[]): void {
  switch (action.action) {
    case 'UPDATE_PROJECT_CONFIG':
      ir.config = { ...ir.config, ...action.payload };
      if (!ir.config.authProviders.includes('jwt')) {
        reject('The generated API always requires sign-in. Mark single endpoints as public instead.');
      }
      return;

    case 'ADD_ENTITY': {
      const fields = action.payload.fields.map((f): Field => ({ ...f }));
      if (!fields.some((f) => f.isPrimaryKey)) {
        const id = fields.find((f) => f.name === 'id');
        if (id) id.isPrimaryKey = true;
      }
      fields.forEach(normalizeDefault);
      ir.entities.push({ name: action.payload.name, fields, indexes: action.payload.indexes ?? [] });
      return;
    }

    case 'REMOVE_ENTITY': {
      const { name } = requireEntity(ir, action.targetEntity);
      ir.entities = ir.entities.filter((e) => e.name !== name);
      ir.relations = ir.relations.filter((r) => r.sourceEntity !== name && r.targetEntity !== name);
      ir.endpoints = ir.endpoints.filter((e) => e.targetEntity !== name);
      const attached = (ir.customSql ?? []).filter((s) => s.targetEntity === name);
      ir.customSql = (ir.customSql ?? []).filter((s) => s.targetEntity !== name);
      if (attached.length > 0) notes.push(`Removed SQL attached to "${name}": ${attached.map((s) => s.name).join(', ')}.`);
      const mentions = ir.customSql.filter((s) => s.sql.includes(`"${name}"`)).map((s) => s.name);
      if (mentions.length > 0) notes.push(`Check ${mentions.join(', ')}: this SQL still mentions "${name}".`);
      return;
    }

    case 'UPDATE_ENTITY': {
      const entity = requireEntity(ir, action.targetEntity);
      if (action.payload.indexes) entity.indexes = action.payload.indexes;
      if (action.payload.name && action.payload.name !== entity.name) {
        renameEntity(ir, entity, action.payload.name, notes);
      }
      return;
    }

    case 'ADD_FIELD': {
      const field: Field = { ...action.payload };
      normalizeDefault(field);
      requireEntity(ir, action.targetEntity).fields.push(field);
      return;
    }

    case 'REMOVE_FIELD': {
      const entity = requireEntity(ir, action.targetEntity);
      const { name } = requireField(entity, action.targetField);
      const lost = new Set(
        ir.relations
          .filter(
            (r) =>
              (r.sourceEntity === entity.name && r.sourceField === name) ||
              (r.targetEntity === entity.name && r.targetField === name)
          )
          .map((r) => r.constraint)
      );
      // Losing one column of a composite key ends the whole key, as it does in Postgres.
      ir.relations = ir.relations.filter((r) => !lost.has(r.constraint));
      entity.fields = entity.fields.filter((f) => f.name !== name);
      const indexes = entity.indexes ?? [];
      entity.indexes = indexes.filter((index) => !index.fields.includes(name));
      if (entity.indexes.length < indexes.length) notes.push(`Removed the indexes that used ${entity.name}.${name}.`);
      entity.seedData = entity.seedData?.map(({ [name]: _removed, ...row }) => row);
      return;
    }

    case 'UPDATE_FIELD':
      return updateField(ir, requireEntity(ir, action.targetEntity), action.targetField, action.payload, notes);

    case 'ADD_ENUM':
      ir.enums.push({ ...action.payload });
      return;

    case 'REMOVE_ENUM': {
      if (!ir.enums.some((e) => e.name === action.targetEnum)) reject(`Enum "${action.targetEnum}" does not exist.`);
      const users = ir.entities.flatMap((e) =>
        e.fields.filter((f) => f.enumName === action.targetEnum).map((f) => `${e.name}.${f.name}`)
      );
      if (users.length > 0) reject(`Enum "${action.targetEnum}" is still used by ${users.join(', ')}.`);
      ir.enums = ir.enums.filter((e) => e.name !== action.targetEnum);
      return;
    }

    case 'UPDATE_ENUM': {
      const target = ir.enums.find((e) => e.name === action.targetEnum) ?? reject(`Enum "${action.targetEnum}" does not exist.`);
      if (action.payload.values) target.values = action.payload.values;
      const nextName = action.payload.name;
      if (nextName && nextName !== target.name) {
        for (const entity of ir.entities) {
          for (const field of entity.fields) if (field.enumName === target.name) field.enumName = nextName;
        }
        target.name = nextName;
      }
      return;
    }

    case 'ADD_RELATION': {
      const { sourceEntity, targetEntity, sourceField, targetField } = action.payload;
      const source = requireEntity(ir, sourceEntity);
      const target = requireEntity(ir, targetEntity);
      if (sourceField) requireField(source, sourceField);
      if (targetField) requireField(target, targetField);
      if (sourceField && targetField && findRelations(ir, action.payload).length > 0) {
        reject(`${sourceEntity}.${sourceField} and ${targetEntity}.${targetField} are already related.`);
      }
      ir.relations.push({ ...action.payload });
      return;
    }

    case 'REMOVE_RELATION': {
      const constraint = requireConstraint(ir, action);
      ir.relations = ir.relations.filter((r) => r.constraint !== constraint);
      return;
    }

    case 'UPDATE_RELATION': {
      const constraint = requireConstraint(ir, action);
      const members = ir.relations.filter((r) => r.constraint === constraint);
      const { type, ...rules } = action.payload;
      if (type === 'MANY_TO_MANY') {
        const { sourceEntity, targetEntity, targetField, onDelete } = members[0];
        ir.relations = ir.relations.filter((r) => r.constraint !== constraint);
        ir.relations.push({ sourceEntity, targetEntity, type, onDelete, ...rules });
        notes.push(`${targetEntity}.${targetField} is no longer a link. Delete the column if you do not need it.`);
        return;
      }
      if (type === 'ONE_TO_MANY' && members[0].type === 'ONE_TO_ONE') relaxOneToOne(ir, members);
      members.forEach((member) => Object.assign(member, rules, type ? { type } : {}));
      return;
    }

    case 'ADD_ENDPOINT':
      ir.endpoints.push({ ...action.payload });
      return;

    case 'REMOVE_ENDPOINT':
      ir.endpoints.splice(requireEndpoint(ir, action), 1);
      return;

    case 'UPDATE_ENDPOINT': {
      const at = requireEndpoint(ir, action);
      ir.endpoints[at] = { ...ir.endpoints[at], ...action.payload };
      return;
    }

    case 'ADD_CUSTOM_SQL':
      ir.customSql = [...(ir.customSql ?? []), action.payload];
      return;

    case 'REMOVE_CUSTOM_SQL':
      if (!ir.customSql?.some((s) => s.id === action.id)) reject('That SQL routine no longer exists.');
      ir.customSql = ir.customSql!.filter((s) => s.id !== action.id);
      return;

    case 'UPDATE_CUSTOM_SQL': {
      const snippet = ir.customSql?.find((s) => s.id === action.id) ?? reject('That SQL routine no longer exists.');
      Object.assign(snippet, action.payload);
      return;
    }

    default: {
      // Adding an action without handling it is a compile error.
      const unhandled: never = action;
      reject(`Unknown action: ${JSON.stringify(unhandled)}`);
    }
  }
}

function updateField(
  ir: CanonicalIR,
  entity: Entity,
  name: string,
  patch: Partial<Omit<Field, 'id'>>,
  notes: string[]
): void {
  const field = requireField(entity, name);
  const { name: nextName, type, ...rest } = patch;

  Object.entries(rest).forEach(([key, value]) => {
    if (value !== undefined) (field as Record<string, unknown>)[key] = value;
  });
  if (rest.isPrimaryKey) {
    if (rest.nullable) reject(`Primary key "${entity.name}.${name}" cannot be nullable.`);
    field.nullable = false;
  }
  if (rest.enumName === null) delete field.enumName;

  if (type && type !== field.type) {
    const changed = setFieldType(ir, entity.name, name, type).slice(1);
    if (changed.length > 0) notes.push(`Also changed ${changed.join(', ')} to ${type}, to match the key.`);
  }
  normalizeDefault(field);
  if (type && rest.defaultValue === undefined && !defaultFits(field)) {
    notes.push(`Removed the default of ${entity.name}.${name}, because it is not a valid ${type}.`);
    delete field.defaultValue;
  }

  if (nextName && nextName !== name) {
    field.name = nextName;
    for (const rel of ir.relations) {
      if (rel.sourceEntity === entity.name && rel.sourceField === name) rel.sourceField = nextName;
      if (rel.targetEntity === entity.name && rel.targetField === name) rel.targetField = nextName;
    }
    entity.indexes?.forEach((index) => {
      index.fields = index.fields.map((f) => (f === name ? nextName : f));
    });
    entity.seedData = entity.seedData?.map((row) => {
      if (!(name in row)) return row;
      const { [name]: value, ...others } = row;
      return { ...others, [nextName]: value };
    });
    const mentions = (ir.customSql ?? [])
      .filter((s) => new RegExp(`\\b${name}\\b`).test(s.sql) && (s.targetEntity === entity.name || s.sql.includes(`"${entity.name}"`)))
      .map((s) => s.name);
    if (mentions.length > 0) notes.push(`Check ${mentions.join(', ')}: this SQL may still use the old name "${name}".`);
  }
}

function defaultFits(field: Field): boolean {
  if (field.defaultValue === undefined || field.defaultValue === null || defaultFunction(field)) return true;
  if (field.type === 'json') {
    try {
      return typeof field.defaultValue === 'string' && JSON.parse(field.defaultValue) !== null;
    } catch {
      return false;
    }
  }
  return parseValue({ type: field.type }, field.defaultValue).ok;
}

function renameEntity(ir: CanonicalIR, entity: Entity, next: string, notes: string[]): void {
  const previous = entity.name;
  entity.name = next;
  for (const rel of ir.relations) {
    if (rel.sourceEntity === previous) rel.sourceEntity = next;
    if (rel.targetEntity === previous) rel.targetEntity = next;
  }
  ir.endpoints.forEach((e) => {
    if (e.targetEntity === previous) e.targetEntity = next;
  });
  const updated: string[] = [];
  for (const snippet of ir.customSql ?? []) {
    if (snippet.targetEntity === previous) snippet.targetEntity = next;
    const sql = renameQuotedIdentifier(snippet.sql, previous, next);
    if (sql !== snippet.sql) {
      snippet.sql = sql;
      updated.push(snippet.name);
    }
  }
  if (updated.length > 0) notes.push(`Updated the table name in ${updated.join(', ')}.`);
}

/** Renames `"Old"` in SQL, leaving text inside single quotes alone. */
export function renameQuotedIdentifier(sql: string, from: string, to: string): string {
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, (token) => (token === `"${from}"` ? `"${to}"` : token));
}

type RelationTarget = Pick<Relation, 'sourceEntity' | 'targetEntity' | 'sourceField' | 'targetField'>;

/** Finds relations between two tables. Either direction works, and columns are optional. */
function findRelations(ir: CanonicalIR, target: RelationTarget): Relation[] {
  const matches = (r: Relation, a: string, aField: string | undefined, b: string, bField: string | undefined) =>
    r.sourceEntity === a &&
    r.targetEntity === b &&
    (!aField || r.sourceField === aField) &&
    (!bField || r.targetField === bField);
  return ir.relations.filter(
    (r) =>
      matches(r, target.sourceEntity, target.sourceField, target.targetEntity, target.targetField) ||
      matches(r, target.targetEntity, target.targetField, target.sourceEntity, target.sourceField)
  );
}

function requireConstraint(ir: CanonicalIR, target: RelationTarget): string {
  const found = findRelations(ir, target);
  const constraints = [...new Set(found.map((r) => r.constraint!))];
  const pair = `${target.sourceEntity} and ${target.targetEntity}`;
  if (constraints.length === 0) reject(`There is no such relation between ${pair}.`);
  if (constraints.length > 1) {
    const options = found.map((r) => `${r.targetEntity}.${r.targetField}`).join(', ');
    reject(`There are several relations between ${pair}. Say which column you mean: ${options}.`);
  }
  return constraints[0];
}

function requireEndpoint(ir: CanonicalIR, target: { targetPath: string; targetMethod: string }): number {
  const at = ir.endpoints.findIndex((e) => e.path === target.targetPath && e.method === target.targetMethod);
  if (at < 0) reject(`Endpoint ${target.targetMethod} ${target.targetPath} does not exist.`);
  return at;
}

/** Lifts the uniqueness that a one-to-one relation put on its columns. */
function relaxOneToOne(ir: CanonicalIR, members: Relation[]): void {
  const child = requireEntity(ir, members[0].targetEntity);
  const columns = members.map((m) => m.targetField!);
  const key = primaryKeyOf(child);
  if (columns.length === 1) {
    if (!key.includes(columns[0]) || key.length > 1) requireField(child, columns[0]).unique = false;
    return;
  }
  child.indexes = (child.indexes ?? []).filter(
    (index) => !(index.unique && !index.name && index.fields.length === columns.length && index.fields.every((f) => columns.includes(f)))
  );
}
