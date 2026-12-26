/**
 * The request rules of a generated API: what a caller may send and what comes back.
 *
 * This file has no imports because it is copied, unchanged, into every generated project.
 * The playground runs the same code, so both accept and reject the same requests.
 */

export type ColumnType = 'string' | 'integer' | 'number' | 'boolean' | 'uuid' | 'datetime' | 'json';

export interface ColumnContract {
  name: string;
  type: ColumnType;
  nullable: boolean;
  /** The database fills it in when it is left out. */
  hasDefault: boolean;
  /** A counting key. Setting one by hand would make the database hand out the same number later. */
  assigned: boolean;
  /** Never returned, and cannot be used as a filter. */
  hidden: boolean;
  /** Can only be set by a caller with the admin role. */
  adminOnly: boolean;
  /** The allowed values of an enum column. */
  values?: string[];
}

export interface TableContract {
  table: string;
  /** Primary key columns, in order. */
  key: string[];
  columns: ColumnContract[];
}

export interface FieldIssue {
  field: string;
  message: string;
}

export class RequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues: FieldIssue[];

  constructor(status: number, code: string, message: string, issues: FieldIssue[] = []) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
export const MAX_INTEGER = 2147483647;
export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;

type Parsed = { ok: true; value: unknown } | { ok: false; message: string };
const fail = (message: string): Parsed => ({ ok: false, message });

/** Checks a JSON value against a column and returns it in the form it is stored in. */
export function parseValue(column: Pick<ColumnContract, 'type' | 'values'>, value: unknown): Parsed {
  switch (column.type) {
    case 'string':
      if (typeof value !== 'string') return fail('must be text');
      if (value.includes('\u0000')) return fail('must not contain null characters');
      if (column.values && !column.values.includes(value)) {
        return fail(`must be one of: ${column.values.join(', ')}`);
      }
      return { ok: true, value };
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return fail('must be a whole number');
      if (Math.abs(value) > MAX_INTEGER) return fail(`must be between -${MAX_INTEGER} and ${MAX_INTEGER}`);
      return { ok: true, value };
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail('must be a number');
      if (Math.abs(value) >= 1e35) return fail('is too large');
      return { ok: true, value };
    case 'boolean':
      return typeof value === 'boolean' ? { ok: true, value } : fail('must be true or false');
    case 'uuid':
      return typeof value === 'string' && UUID.test(value)
        ? { ok: true, value: value.toLowerCase() }
        : fail('must be a UUID');
    case 'datetime': {
      const match = typeof value === 'string' ? DATE_TIME.exec(value) : null;
      const time = match ? Date.parse(value as string) : NaN;
      // Date rolls 31 February over to March, so the calendar day is checked separately.
      const day = match ? new Date(Date.UTC(+match[1], +match[2] - 1, +match[3])) : null;
      if (!match || Number.isNaN(time) || day?.getUTCDate() !== +match[3] || +match[1] < 1) {
        return fail('must be an ISO date such as 2026-01-31 or 2026-01-31T09:30:00Z');
      }
      return { ok: true, value: new Date(time).toISOString() };
    }
    case 'json': {
      if (value === undefined || value === null) return fail('must be a JSON value');
      return JSON.stringify(value).includes('\\u0000')
        ? fail('must not contain null characters')
        : { ok: true, value };
    }
  }
}

/** Reads a value from a URL, where everything is text. */
export function parseText(column: Pick<ColumnContract, 'type' | 'values'>, text: string): Parsed {
  if (column.type === 'integer' || column.type === 'number') {
    return parseValue(column, /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text);
  }
  if (column.type === 'boolean') {
    return parseValue(column, text === 'true' ? true : text === 'false' ? false : text);
  }
  return parseValue(column, text);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Validates a create or update body. Throws a RequestError that lists every problem. */
export function parseBody(
  table: TableContract,
  body: unknown,
  mode: 'create' | 'update',
  caller: { isAdmin: boolean }
): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new RequestError(400, 'INVALID_BODY', 'The request body must be a JSON object.');
  }
  const issues: FieldIssue[] = [];
  const forbidden: FieldIssue[] = [];
  const data: Record<string, unknown> = {};
  const known = new Map(table.columns.map((column) => [column.name, column]));

  for (const field of Object.keys(body)) {
    const column = known.get(field);
    if (!column) {
      issues.push({ field, message: 'is not a column of this table' });
      continue;
    }
    if (mode === 'create' && column.assigned) {
      issues.push({ field, message: 'is assigned by the database' });
      continue;
    }
    if (mode === 'update' && table.key.includes(field)) {
      issues.push({ field, message: 'is part of the primary key and cannot be changed' });
      continue;
    }
    if (column.adminOnly && !caller.isAdmin) {
      forbidden.push({ field, message: 'can only be set by an admin' });
      continue;
    }
    const value = body[field];
    if (value === null) {
      if (column.nullable) data[field] = null;
      else issues.push({ field, message: 'must not be null' });
      continue;
    }
    const parsed = parseValue(column, value);
    if (parsed.ok) data[field] = parsed.value;
    else issues.push({ field, message: parsed.message });
  }

  if (mode === 'create') {
    for (const column of table.columns) {
      if (column.name in body || column.nullable || column.hasDefault) continue;
      if (column.adminOnly && !caller.isAdmin) {
        forbidden.push({ field: column.name, message: 'is required and can only be set by an admin' });
      } else {
        issues.push({ field: column.name, message: 'is required' });
      }
    }
  } else if (Object.keys(body).length === 0) {
    throw new RequestError(400, 'INVALID_BODY', 'Send at least one column to update.');
  }

  if (forbidden.length > 0) {
    throw new RequestError(403, 'FORBIDDEN_FIELDS', 'Some columns can only be set by an admin.', forbidden);
  }
  if (issues.length > 0) {
    throw new RequestError(400, 'INVALID_FIELDS', 'Some columns are missing or invalid.', issues);
  }
  return data;
}

/** Reads the `:id` part of a URL. Composite keys are written as `a::b`, in key order. */
export function parseKey(table: TableContract, text: string): Record<string, unknown> {
  const parts = table.key.length === 1 ? [text] : text.split('::');
  if (parts.length !== table.key.length) {
    throw new RequestError(400, 'INVALID_KEY', `The key must look like ${table.key.join('::')}.`);
  }
  const key: Record<string, unknown> = {};
  table.key.forEach((name, i) => {
    const column = table.columns.find((c) => c.name === name)!;
    const parsed = parseText(column, parts[i]);
    if (!parsed.ok) {
      throw new RequestError(400, 'INVALID_KEY', `${name} ${parsed.message}.`, [
        { field: name, message: parsed.message },
      ]);
    }
    key[name] = parsed.value;
  });
  return key;
}

export interface ListQuery {
  /** Text columns match when they contain the value, ignoring case. Others must be equal. */
  filters: { column: string; match: 'contains' | 'equals'; value: unknown }[];
  limit: number;
  offset: number;
}

export function parseListQuery(table: TableContract, query: Record<string, unknown>): ListQuery {
  const issues: FieldIssue[] = [];
  const result: ListQuery = { filters: [], limit: DEFAULT_PAGE_SIZE, offset: 0 };

  for (const [name, raw] of Object.entries(query)) {
    if (typeof raw !== 'string') {
      issues.push({ field: name, message: 'can only be given once' });
      continue;
    }
    if (name === 'limit' || name === 'offset') {
      const value = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
      const valid = name === 'limit' ? value >= 1 && value <= MAX_PAGE_SIZE : value >= 0;
      if (valid) result[name] = value;
      else {
        issues.push({
          field: name,
          message: name === 'limit' ? `must be from 1 to ${MAX_PAGE_SIZE}` : 'must be 0 or more',
        });
      }
      continue;
    }
    const column = table.columns.find((c) => c.name === name);
    if (!column || column.hidden || column.type === 'json') {
      issues.push({ field: name, message: 'cannot be used as a filter' });
      continue;
    }
    const contains = column.type === 'string' && !column.values;
    const parsed = parseText(column, raw);
    if (parsed.ok) {
      result.filters.push({ column: name, match: contains ? 'contains' : 'equals', value: parsed.value });
    } else issues.push({ field: name, message: parsed.message });
  }
  if (issues.length > 0) {
    throw new RequestError(400, 'INVALID_QUERY', 'Some query parameters are invalid.', issues);
  }
  return result;
}

/** Shapes a stored row for a response: hidden columns are left out, dates and decimals are plain JSON. */
export function toResponse(table: TableContract, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of table.columns) {
    if (column.hidden) continue;
    const value = row[column.name];
    if (value === null || value === undefined) out[column.name] = null;
    else if (column.type === 'datetime') out[column.name] = new Date(value as string | Date).toISOString();
    else if (column.type === 'number') out[column.name] = Number(value);
    else out[column.name] = value;
  }
  return out;
}
