import type { CanonicalIR, Entity, Field, ReferentialAction, Relation } from './schema';
import { nameStem, singular, snakeName, uniqueName } from './names';

export const findEntity = (ir: CanonicalIR, name: string): Entity | undefined =>
  ir.entities.find((e) => e.name === name);

export const findField = (entity: Entity | undefined, name: string | undefined): Field | undefined =>
  entity?.fields.find((f) => f.name === name);

/** Before normalisation a column called `id` counts as the key unless it says otherwise. */
export const isPrimaryKey = (field: Field): boolean => field.isPrimaryKey ?? field.name === 'id';

export const primaryKeyOf = (entity: Entity): string[] =>
  entity.fields.filter(isPrimaryKey).map((f) => f.name);

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

/** Whether these columns together are guaranteed unique, so a foreign key may reference them. */
export function isUniqueKey(entity: Entity, columns: string[]): boolean {
  if (sameSet(primaryKeyOf(entity), columns)) return true;
  if (columns.length === 1 && findField(entity, columns[0])?.unique) return true;
  return (entity.indexes ?? []).some((index) => index.unique && sameSet(index.fields, columns));
}

/** One foreign key constraint, with all of its column pairs. */
export interface ForeignKey {
  constraint: string;
  type: 'ONE_TO_ONE' | 'ONE_TO_MANY';
  parent: string;
  child: string;
  /** `parentColumns[i]` is referenced by `childColumns[i]`. */
  parentColumns: string[];
  childColumns: string[];
  onDelete: ReferentialAction;
  onUpdate: ReferentialAction;
}

export const DEFAULT_ON_DELETE: ReferentialAction = 'RESTRICT';
export const DEFAULT_ON_UPDATE: ReferentialAction = 'CASCADE';

/** Every foreign key in a normalised schema. The generator, validator and canvas all use this. */
export function foreignKeysOf(ir: CanonicalIR): ForeignKey[] {
  const keys = new Map<string, ForeignKey>();
  for (const rel of ir.relations) {
    if (rel.type === 'MANY_TO_MANY' || !rel.sourceField || !rel.targetField) continue;
    const id = rel.constraint ?? `${rel.targetEntity}.${rel.targetField}`;
    const key = keys.get(id);
    if (key) {
      key.parentColumns.push(rel.sourceField);
      key.childColumns.push(rel.targetField);
      continue;
    }
    keys.set(id, {
      constraint: id,
      type: rel.type,
      parent: rel.sourceEntity,
      child: rel.targetEntity,
      parentColumns: [rel.sourceField],
      childColumns: [rel.targetField],
      onDelete: rel.onDelete ?? DEFAULT_ON_DELETE,
      onUpdate: rel.onUpdate ?? DEFAULT_ON_UPDATE,
    });
  }
  return [...keys.values()];
}

/** `customer_id` and `customerId` both point at `Customer.id`; `sku` points at `Product.sku`. */
function namesParent(column: string, parent: Entity, parentKey: string): boolean {
  const bare = column.replace(/_/g, '').toLowerCase();
  if (parentKey.toLowerCase() !== 'id' && column.toLowerCase() === parentKey.toLowerCase()) return true;
  return bare === nameStem(parent.name) + parentKey.replace(/_/g, '').toLowerCase();
}

function keyStrength(entity: Entity, field: Field): number {
  const pk = primaryKeyOf(entity);
  if (pk.length === 1 && pk[0] === field.name) return 3;
  if (field.unique) return 2;
  return pk.includes(field.name) ? 1 : 0;
}

/** Puts a relation into the fixed direction: source is referenced, target holds the key. */
export function orientRelation(ir: CanonicalIR, rel: Relation): Relation {
  const source = findEntity(ir, rel.sourceEntity);
  const target = findEntity(ir, rel.targetEntity);
  const sourceField = findField(source, rel.sourceField);
  const targetField = findField(target, rel.targetField);
  if (!source || !target || !sourceField || !targetField || source === target) return rel;

  const targetNamesSource = namesParent(targetField.name, source, sourceField.name);
  const sourceNamesTarget = namesParent(sourceField.name, target, targetField.name);
  const reversed =
    targetNamesSource !== sourceNamesTarget
      ? sourceNamesTarget
      : keyStrength(target, targetField) > keyStrength(source, sourceField);
  if (!reversed) return rel;
  return {
    ...rel,
    sourceEntity: rel.targetEntity,
    sourceField: rel.targetField,
    targetEntity: rel.sourceEntity,
    targetField: rel.sourceField,
  };
}

/**
 * Fills in columns a relation left out. It uses the parent's primary key and a column named
 * after it, and adds that column if it does not exist. It never guesses an unrelated one.
 */
export function completeRelation(ir: CanonicalIR, rel: Relation): Relation[] {
  if (rel.sourceField && rel.targetField) return [rel];
  const parent = findEntity(ir, rel.sourceEntity);
  const child = findEntity(ir, rel.targetEntity);
  if (!parent || !child) return [rel];

  const parentColumns = rel.sourceField ? [rel.sourceField] : primaryKeyOf(parent);
  if (rel.targetField && parentColumns.length > 1) return [rel];

  return parentColumns.map((parentColumn) => {
    const parentField = findField(parent, parentColumn);
    let column =
      rel.targetField ??
      child.fields.find((f) => f.type === parentField?.type && namesParent(f.name, parent, parentColumn))
        ?.name;
    if (!column) {
      column = uniqueName(
        parent === child
          ? `parent_${snakeName(parentColumn)}`
          : `${snakeName(singular(parent.name))}_${snakeName(parentColumn)}`,
        child.fields.map((f) => f.name)
      );
      child.fields.push({
        name: column,
        type: parentField?.type ?? 'uuid',
        // The first row of a self-referencing table has nothing to point at.
        nullable: parent === child || rel.onDelete === 'SET NULL',
        unique: false,
        isPrimaryKey: false,
      });
    }
    return { ...rel, sourceField: parentColumn, targetField: column };
  });
}

/** Turns a many-to-many relation into a join table. Returns the table's name. */
export function addJoinTable(ir: CanonicalIR, rel: Relation): string | null {
  const left = findEntity(ir, rel.sourceEntity);
  const right = findEntity(ir, rel.targetEntity);
  if (!left || !right) return null;

  const pascal = /^[A-Z]/.test(left.name) && /^[A-Z]/.test(right.name);
  const name = uniqueName(pascal ? `${left.name}${right.name}` : `${left.name}_${right.name}`, [
    ...ir.entities.map((e) => e.name),
    ...ir.enums.map((e) => e.name),
  ]);
  const join: Entity = { name, fields: [], indexes: [] };
  ir.entities.push(join);

  [left, right].forEach((side, i) => {
    // A renamed table keeps its constraint IDs, so this name may already be in use.
    const constraint = uniqueName(
      `${name}.${i === 0 ? 'left' : 'right'}`,
      ir.relations.flatMap((r) => (r.constraint ? [r.constraint] : []))
    );
    for (const column of primaryKeyOf(side)) {
      const prefix = i === 1 && left === right ? 'related_' : '';
      const fk = uniqueName(
        `${prefix}${snakeName(singular(side.name))}_${snakeName(column)}`,
        join.fields.map((f) => f.name)
      );
      join.fields.push({
        name: fk,
        type: findField(side, column)!.type,
        nullable: false,
        unique: false,
        isPrimaryKey: true,
      });
      ir.relations.push({
        constraint,
        sourceEntity: side.name,
        sourceField: column,
        targetEntity: name,
        targetField: fk,
        type: 'ONE_TO_MANY',
        onDelete: rel.onDelete === 'RESTRICT' ? 'RESTRICT' : 'CASCADE',
        ...(rel.onUpdate ? { onUpdate: rel.onUpdate } : {}),
      });
    }
  });
  return name;
}

/** Tables that can only be filled if another table in the same loop is filled first. */
export function findRequiredCycles(ir: CanonicalIR): string[][] {
  const requires = new Map<string, Set<string>>();
  for (const key of foreignKeysOf(ir)) {
    const child = findEntity(ir, key.child);
    if (key.childColumns.some((c) => findField(child, c)?.nullable)) continue;
    requires.set(key.child, (requires.get(key.child) ?? new Set()).add(key.parent));
  }
  const cycles: string[][] = [];
  const done = new Set<string>();
  const visit = (name: string, path: string[]) => {
    const at = path.indexOf(name);
    if (at >= 0) {
      cycles.push(path.slice(at));
      return;
    }
    if (done.has(name)) return;
    requires.get(name)?.forEach((parent) => visit(parent, [...path, name]));
    done.add(name);
  };
  ir.entities.forEach((e) => visit(e.name, []));
  return cycles;
}
