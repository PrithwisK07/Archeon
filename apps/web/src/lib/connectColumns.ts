import { findEntity, findField, type CanonicalIR, type SchemaAction } from '@zero-dollar/ir-core';

/**
 * The actions for a wire drawn between two columns. They are applied together, so a
 * refused relation cannot leave a half-made change behind.
 */
export function connectColumns(
  ir: CanonicalIR,
  source: string,
  sourceField: string | undefined,
  target: string,
  targetField: string | undefined
): SchemaAction[] {
  const from = findField(findEntity(ir, source), sourceField);
  const to = findField(findEntity(ir, target), targetField);
  const relation = { sourceEntity: source, targetEntity: target, type: 'ONE_TO_MANY' as const };

  // Key to key: people mean "link these tables", so the target gets its own link column.
  if (from?.isPrimaryKey && to?.isPrimaryKey) {
    return [{ action: 'ADD_RELATION', payload: { ...relation, sourceField } }];
  }

  const actions: SchemaAction[] = [];
  // A new, empty text column takes the type of the key. Anything else keeps its type.
  const isBlank =
    to?.type === 'string' && !to.unique && !to.enumName && !findEntity(ir, target)?.seedData?.length;
  if (from?.isPrimaryKey && to && isBlank && from.type !== to.type) {
    actions.push({
      action: 'UPDATE_FIELD',
      targetEntity: target,
      targetField: to.name,
      payload: { type: from.type },
    });
  }
  actions.push({ action: 'ADD_RELATION', payload: { ...relation, sourceField, targetField } });
  return actions;
}
