import type { CanonicalIR, Field, Relation } from '@zero-dollar/ir-core';

const column = (f: Field) =>
  [
    `  ${f.name} ${f.enumName ? `enum ${f.enumName}` : f.type}`,
    f.isPrimaryKey && 'primary key',
    f.nullable && 'nullable',
    f.unique && 'unique',
    f.defaultValue !== undefined && f.defaultValue !== null && `default ${JSON.stringify(f.defaultValue)}`,
    f.hidden && 'hidden',
    f.adminOnly && 'adminOnly',
  ]
    .filter(Boolean)
    .join(', ');

const relation = (r: Relation) =>
  `${r.targetEntity}.${r.targetField} -> ${r.sourceEntity}.${r.sourceField} (${r.type}, onDelete ${r.onDelete}, onUpdate ${r.onUpdate})`;

/**
 * The whole design as text. Every table is included, because the model can only respect what
 * it can see. Sample rows, notes and SQL bodies are not: they may hold private data.
 */
export function describeDesign(ir: CanonicalIR): string {
  const section = (title: string, lines: string[]) => `${title}:\n${lines.join('\n') || '(none)'}`;
  return [
    section(
      'TABLES',
      ir.entities.map((e) =>
        [
          e.name,
          ...e.fields.map(column),
          ...(e.indexes ?? []).map((i) => `  index on (${i.fields.join(', ')})${i.unique ? ' unique' : ''} ${i.type ?? 'BTree'}`),
        ].join('\n')
      )
    ),
    section('FOREIGN KEYS (child -> parent)', ir.relations.map(relation)),
    section('ENUMS', ir.enums.map((e) => `${e.name}: ${e.values.join(', ')}`)),
    section('CUSTOM ENDPOINTS', ir.endpoints.map((e) => `${e.method} ${e.path}`)),
    section('SQL ROUTINES (you cannot change these)', (ir.customSql ?? []).map((s) => `${s.type} ${s.name}${s.targetEntity ? ` on ${s.targetEntity}` : ''}`)),
  ].join('\n\n');
}
