import { uniqueName, type CanonicalIR, type SchemaAction } from '@zero-dollar/ir-core';

/** The table that "Add table" creates. */
export function newTableAction(ir: CanonicalIR): SchemaAction {
  let n = ir.entities.length + 1;
  const names = ir.entities.map((e) => e.name.toLowerCase());
  while (names.includes(`table_${n}`)) n++;
  const base = { nullable: false, unique: false, isPrimaryKey: false } as const;
  return {
    action: 'ADD_ENTITY',
    payload: {
      name: `table_${n}`,
      fields: [
        { ...base, name: 'id', type: 'uuid', isPrimaryKey: true },
        { ...base, name: 'created_at', type: 'datetime', defaultValue: 'now()' },
      ],
    },
  };
}

export function duplicateTableAction(ir: CanonicalIR, table: string): SchemaAction | null {
  const source = ir.entities.find((e) => e.name === table);
  if (!source) return null;
  const name = uniqueName(
    `${source.name.replace(/_copy\d*$/, '')}_copy`,
    [...ir.entities.map((e) => e.name), ...ir.enums.map((e) => e.name)]
  );
  return {
    action: 'ADD_ENTITY',
    payload: {
      name,
      fields: source.fields.map(({ id: _id, ...field }) => ({
        ...field,
        isPrimaryKey: field.isPrimaryKey === true,
      })),
      // Index names must be unique, so copies get generated ones.
      indexes: source.indexes?.map(({ name: _name, ...index }) => index),
    },
  };
}
