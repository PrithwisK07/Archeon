import {
  findField,
  isAutoIncrement,
  isGeneratedUuid,
  parseText,
  type CanonicalIR,
  type Entity,
  type Field,
} from '@zero-dollar/ir-core';
import { columnLinksOf } from '../../../lib/columnLinks';
import type { EndpointMethod, KeyValueField } from './playgroundTypes';

const asText = (value: unknown): string =>
  value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);

/** The parent keys a foreign key column may take, for the picker beside the value. */
function linkOptions(ir: CanonicalIR, entity: Entity | undefined, column: string): KeyValueField['fkInfo'] {
  const link = columnLinksOf(ir).find((l) => l.child === entity?.name && l.childColumn === column);
  if (!link) return undefined;
  const rows = ir.entities.find((e) => e.name === link.parent)?.seedData ?? [];
  return {
    parentEntity: link.parent,
    parentPkField: link.parentColumn,
    options: rows.map((r) => asText(r[link.parentColumn])).filter(Boolean),
  };
}

function exampleValue(ir: CanonicalIR, field: Field): unknown {
  const values = ir.enums.find((e) => e.name === field.enumName)?.values;
  switch (field.type) {
    case 'string':
      return values?.[0] ?? `new ${field.name}`;
    case 'integer':
    case 'number':
      return 100;
    case 'boolean':
      return true;
    case 'uuid':
      return crypto.randomUUID();
    case 'datetime':
      return new Date().toISOString();
    case 'json':
      return {};
  }
}

/** A starting body for POST, or the current values of the chosen row for PUT. */
export function buildRequestBody(
  ir: CanonicalIR,
  entity: Entity,
  method: EndpointMethod,
  row?: Record<string, unknown>
): { kvFields: KeyValueField[]; jsonText: string } {
  const body: Record<string, unknown> = {};
  for (const field of entity.fields) {
    if (isAutoIncrement(ir, entity, field) || isGeneratedUuid(ir, entity, field)) continue;
    if (method === 'PUT') {
      if (!field.isPrimaryKey) body[field.name] = row?.[field.name] ?? null;
      continue;
    }
    const link = columnLinksOf(ir).find((l) => l.child === entity.name && l.childColumn === field.name);
    const parent = ir.entities.find((e) => e.name === link?.parent)?.seedData?.[0];
    if (link) body[field.name] = parent?.[link.parentColumn] ?? (field.nullable ? null : exampleValue(ir, field));
    else body[field.name] = exampleValue(ir, field);
  }
  const jsonText = JSON.stringify(body, null, 2);
  return { jsonText, kvFields: jsonToRows(jsonText, ir, entity) ?? [] };
}

/** Form rows to JSON. Text that does not fit the column is sent as typed, so the API can refuse it. */
export function rowsToJson(kvFields: KeyValueField[], entity?: Entity): string {
  const body: Record<string, unknown> = {};
  for (const { enabled, key: rawKey, value, type } of kvFields) {
    const key = rawKey.trim();
    if (!enabled || !key) continue;
    const field = findField(entity, key);
    const columnType = field?.type ?? type;
    if (value === '' && field?.nullable) body[key] = null;
    else if (columnType === 'json') {
      try {
        body[key] = JSON.parse(value);
      } catch {
        body[key] = value;
      }
    } else {
      const parsed = parseText({ type: columnType }, value);
      body[key] = parsed.ok && columnType !== 'datetime' ? parsed.value : value;
    }
  }
  return JSON.stringify(body, null, 2);
}

/** JSON to form rows, or null when the JSON is not an object. Throws on a syntax error. */
export function jsonToRows(json: string, ir: CanonicalIR, entity: Entity | undefined): KeyValueField[] | null {
  const parsed = JSON.parse(json || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return Object.entries(parsed).map(([key, value], i) => ({
    id: `kv_${key}_${i}`,
    enabled: true,
    key,
    value: asText(value),
    type:
      findField(entity, key)?.type ??
      (typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string'),
    fkInfo: linkOptions(ir, entity, key),
  }));
}
