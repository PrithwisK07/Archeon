import { RequestError, parseBody, parseKey, parseListQuery, toResponse } from './contract';
import { tableContract } from './policy';
import { deleteRows, insertRow, updateRow, type Row, type RowEnvironment } from './rows';
import type { CanonicalIR } from './schema';

export interface ApiRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  table: string;
  /** The `:id` part of the path, for everything except list and create. */
  key?: string;
  query?: Record<string, unknown>;
  body?: unknown;
  isAdmin?: boolean;
}

export interface ApiResponse {
  status: number;
  body: unknown;
  /** The state after the request. The same object when nothing changed. */
  ir: CanonicalIR;
}

const compare = (a: unknown, b: unknown): number =>
  a === b ? 0 : (a as string | number) < (b as string | number) ? -1 : 1;

/**
 * Answers a request the way the generated API does, using the sample rows as the database.
 * The generated project has the same rules in `src/lib/http.ts`; a test runs both side by side.
 */
export function handleApiRequest(ir: CanonicalIR, request: ApiRequest, env?: RowEnvironment): ApiResponse {
  try {
    const contract = tableContract(ir, request.table);
    const rows: Row[] = ir.entities.find((e) => e.name === request.table)!.seedData ?? [];
    const caller = { isAdmin: request.isAdmin === true };
    const respond = (status: number, row: Row, next = ir): ApiResponse => ({
      status,
      body: { data: toResponse(contract, row) },
      ir: next,
    });

    if (request.key === undefined) {
      if (request.method === 'POST') {
        const values = parseBody(contract, request.body, 'create', caller);
        const created = insertRow(ir, request.table, values, env);
        return respond(201, created.row, created.ir);
      }
      const { filters, limit, offset } = parseListQuery(contract, request.query ?? {});
      const matching = rows
        .filter((row) =>
          filters.every(({ column, match, value }) => {
            const own = row[column];
            if (own === null || own === undefined) return false;
            return match === 'contains'
              ? String(own).toLowerCase().includes(String(value).toLowerCase())
              : own === value;
          })
        )
        .sort((a, b) => contract.key.reduce((order, k) => order || compare(a[k], b[k]), 0));
      return {
        status: 200,
        body: {
          data: matching.slice(offset, offset + limit).map((row) => toResponse(contract, row)),
          total: matching.length,
          limit,
          offset,
        },
        ir,
      };
    }

    const key = parseKey(contract, request.key);
    // The body is checked before the row is looked up, as in the generated API.
    const patch = request.method === 'PUT' ? parseBody(contract, request.body, 'update', caller) : null;
    const index = rows.findIndex((row) => contract.key.every((k) => row[k] === key[k]));
    if (index < 0) throw new RequestError(404, 'NOT_FOUND', `No ${request.table} row has this key.`);

    if (patch) {
      const updated = updateRow(ir, request.table, index, patch);
      return respond(200, updated.row, updated.ir);
    }
    if (request.method === 'DELETE') {
      return respond(200, rows[index], deleteRows(ir, request.table, [index]).ir);
    }
    return respond(200, rows[index]);
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    return {
      status: error.status,
      body: { error: { code: error.code, message: error.message, details: error.issues } },
      ir,
    };
  }
}
