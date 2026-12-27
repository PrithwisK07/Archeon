import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  deleteRows,
  insertRow,
  primaryKeyOf,
  updateRow,
  type CanonicalIR,
  type Entity,
  type Field,
  type Row,
} from '@zero-dollar/ir-core';
import { createDatabaseSql, layoutOf } from '../src';
import { random, randomSchema } from './schemas';

/**
 * Runs the same statements on the row engine and on PostgreSQL. After every one, both must
 * have accepted or refused it, and must hold the same rows.
 */
let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.waitReady;
});
afterAll(() => db.close());

const q = (name: string) => `"${name}"`;
const uuid = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;

/** Few distinct values, so keys collide and links often match. */
function someValue(r: ReturnType<typeof random>, ir: CanonicalIR, field: Field): unknown {
  if (field.nullable && r.chance(0.2)) return null;
  const values = ir.enums.find((e) => e.name === field.enumName)?.values;
  const n = r.int(4);
  switch (field.type) {
    case 'string': return values ? r.pick(values) : `v${n}`;
    case 'integer': return n;
    case 'number': return n + 0.25;
    case 'boolean': return n % 2 === 0;
    case 'uuid': return uuid(n);
    case 'datetime': return `2026-01-0${n + 1}T00:00:00.000Z`;
    case 'json': return { n };
  }
}

const param = (field: Field, value: unknown) => (field.type === 'json' && value !== null ? JSON.stringify(value) : value);
const cast = (field: Field) => (field.enumName ? `::${q(field.enumName)}` : field.type === 'json' ? '::jsonb' : '');

function plain(entity: Entity, row: Row): string {
  return JSON.stringify(
    entity.fields.map((f) => {
      const v = row[f.name];
      if (v === null || v === undefined) return null;
      if (f.type === 'datetime') return new Date(v as string).toISOString();
      return f.type === 'number' ? Number(v) : v;
    })
  );
}

it('accepts, refuses and stores exactly what Postgres does', async () => {
  const counts = { accepted: 0, refused: 0, cascaded: 0 };
  for (let seed = 0; seed < 250; seed++) {
    const r = random(seed * 7 + 1);
    let ir = randomSchema(seed);
    if (ir.entities.length === 0) continue;
    await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await db.exec(createDatabaseSql(ir));
    expect(layoutOf(ir).foreignKeys.map((k) => k.constraint)).toHaveLength(layoutOf(ir).foreignKeys.length);

    for (let step = 0; step < 40; step++) {
      const entity = r.pick(ir.entities);
      const rows = entity.seedData ?? [];
      const kind = rows.length === 0 ? 'insert' : r.pick(['insert', 'insert', 'insert', 'update', 'update', 'delete'] as const);
      let run: () => CanonicalIR;
      let sql: string;
      let params: unknown[] = [];

      if (kind === 'insert') {
        const values = Object.fromEntries(entity.fields.map((f) => [f.name, someValue(r, ir, f)]));
        run = () => insertRow(ir, entity.name, values).ir;
        sql = `INSERT INTO ${q(entity.name)} (${entity.fields.map((f) => q(f.name))}) VALUES (${entity.fields.map((f, i) => `$${i + 1}${cast(f)}`)})`;
        params = entity.fields.map((f) => param(f, values[f.name]));
      } else {
        const index = r.int(rows.length);
        const keys = primaryKeyOf(entity);
        const where = (from: number) => keys.map((k, i) => `${q(k)} = $${from + i}`).join(' AND ');
        const keyParams = keys.map((k) => rows[index][k]);
        if (kind === 'update') {
          const field = r.pick(entity.fields);
          const value = someValue(r, ir, field);
          run = () => updateRow(ir, entity.name, index, { [field.name]: value }).ir;
          sql = `UPDATE ${q(entity.name)} SET ${q(field.name)} = $1${cast(field)} WHERE ${where(2)}`;
          params = [param(field, value), ...keyParams];
        } else {
          run = () => {
            const result = deleteRows(ir, entity.name, [index]);
            counts.cascaded += result.cascaded;
            return result.ir;
          };
          sql = `DELETE FROM ${q(entity.name)} WHERE ${where(1)}`;
          params = keyParams;
        }
      }

      const [mine, theirs] = [
        (() => { try { return { ir: run() }; } catch (e) { return { error: (e as Error).message }; } })(),
        await db.query(sql, params).then(() => ({ error: undefined }), (e: Error) => ({ error: e.message })),
      ];
      const label = `seed ${seed}, step ${step}: ${sql} ${JSON.stringify(params)}\nours: ${'error' in mine ? mine.error : 'accepted'}\nPostgres: ${theirs.error ?? 'accepted'}`;
      expect('error' in mine, label).toBe(theirs.error !== undefined);
      if ('error' in mine) {
        counts.refused++;
        continue;
      }
      counts.accepted++;
      ir = mine.ir!;
      for (const e of ir.entities) {
        const stored = (await db.query<Row>(`SELECT * FROM ${q(e.name)}`)).rows.map((row) => plain(e, row)).sort();
        expect((e.seedData ?? []).map((row) => plain(e, row)).sort(), `${label}\ntable ${e.name}`).toEqual(stored);
      }
    }
  }
  // Guards against the test quietly becoming trivial.
  expect(counts.accepted).toBeGreaterThan(2000);
  expect(counts.refused).toBeGreaterThan(1000);
  expect(counts.cascaded).toBeGreaterThan(20);
}, 180_000);
