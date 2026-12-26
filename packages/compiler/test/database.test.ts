import * as prisma from '@prisma/prisma-schema-wasm';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyActions, validateIR, type CanonicalIR, type SchemaAction } from '@zero-dollar/ir-core';
import { createDatabaseSql, createdObjects, layoutOf, migrateDatabaseSql, plainNumber, prismaSchema } from '../src';
import { field, id, link, randomSchema, samples, schema, table } from './schemas';

let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.waitReady;
});
afterAll(() => db.close());

function prismaErrors(schemaText: string): string {
  try {
    prisma.validate(JSON.stringify({ prismaSchema: schemaText, noColor: true }));
    return '';
  } catch (error) {
    return JSON.parse((error as Error).message).message;
  }
}

const reset = () => db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');

/** Everything about the database that the design decides, straight from Postgres. */
async function describeDatabase() {
  const query = async (sql: string) => (await db.query<{ line: string }>(sql)).rows.map((r) => r.line).sort();
  return {
    columns: await query(`SELECT c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
        || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
        || COALESCE(' default ' || regexp_replace(pg_get_expr(d.adbin, d.adrelid), 'nextval\\(.*\\)', 'nextval'), '') AS line
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`),
    constraints: await query(`SELECT conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS line
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('p', 'f', 'u')`),
    indexes: await query(`SELECT indexdef AS line FROM pg_indexes WHERE schemaname = 'public'`),
    enums: await query(`SELECT t.typname || ': ' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS line
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid GROUP BY t.typname`),
  };
}

describe.each(Object.entries(samples))('%s', (_name, build) => {
  it('is valid by our rules, valid Prisma, and runs on Postgres', async () => {
    const ir = build();
    expect(validateIR(ir)).toEqual([]);
    expect(prismaErrors(prismaSchema(layoutOf(ir)))).toBe('');
    await reset();
    await db.exec(createDatabaseSql(ir));
    expect((await describeDatabase()).columns.length).toBeGreaterThan(0);
  });
});

describe('what the exported database stores', () => {
  it('keeps defaults exactly as designed', async () => {
    await reset();
    await db.exec(createDatabaseSql(samples['every type, default and index']()));
    const { rows } = await db.query<Record<string, unknown>>('INSERT INTO "Thing" DEFAULT VALUES RETURNING *');
    expect(rows[0]).toMatchObject({
      id: 1, text: 'it\'s "quoted"\\\n', count: -5, on: true, meta: { a: "it's" }, status: 'draft', email: null, at: new Date('2026-01-31T09:30:00Z'),
    });
    expect([Number(rows[0].price), Number(rows[0].huge), Number(rows[0].tiny)]).toEqual([129.99, 1e21, 1e-9]);
  });

  it('writes numbers out in full', () => {
    expect([1e21, 1e-9, -1.5e-7, 12, 1.25e22].map(plainNumber)).toEqual(['1000000000000000000000', '0.000000001', '-0.00000015', '12', '12500000000000000000000']);
  });
});

describe('random designs', () => {
  it('are always valid Prisma and always run on Postgres', async () => {
    for (let seed = 0; seed < 300; seed++) {
      const ir = randomSchema(seed);
      expect(prismaErrors(prismaSchema(layoutOf(ir))), `seed ${seed}`).toBe('');
      await reset();
      await db.exec(createDatabaseSql(ir)).catch((e) => expect.fail(`seed ${seed}: ${e.message}`));
    }
  });
});

describe('migrations', () => {
  async function expectSameAsFresh(before: CanonicalIR, after: CanonicalIR, label: string) {
    await reset();
    await db.exec(createDatabaseSql(after));
    const fresh = await describeDatabase();
    await reset();
    await db.exec(createDatabaseSql(before));
    const { sql } = migrateDatabaseSql(before, after);
    await db.transaction((tx) => tx.exec(sql)).catch((e) => expect.fail(`${label}: ${e.message}\n${sql}`));
    expect(await describeDatabase(), `${label}\n${sql}`).toEqual(fresh);
  }

  it('give the same database as creating it from nothing', async () => {
    for (let seed = 0; seed < 300; seed++) {
      const before = randomSchema(seed);
      await expectSameAsFresh(before, randomSchema(seed + 10_000, before, 10), `seed ${seed}`);
    }
  });

  it('are empty when nothing changed', () => {
    for (const build of Object.values(samples)) expect(migrateDatabaseSql(build(), build())).toEqual({ sql: '', warnings: [] });
  });

  const change = (ir: CanonicalIR, ...actions: unknown[]) => applyActions(ir, actions as SchemaAction[]).ir;

  it('keep rows through renames, type changes and enum changes', async () => {
    const before = schema([table('Customer', id(), field('email'), field('zip'), field('status', 'string', { enumName: 'Status', defaultValue: 'draft' })), table('Invoice', id(), field('customer_id', 'uuid'))], [link('Customer.id', 'Invoice.customer_id')], { enums: [{ name: 'Status', values: ['draft', 'live'] }] });
    const after = change(before,
      { action: 'UPDATE_ENTITY', targetEntity: 'Customer', payload: { name: 'Client' } },
      { action: 'UPDATE_FIELD', targetEntity: 'Client', targetField: 'email', payload: { name: 'mail', unique: true } },
      { action: 'UPDATE_FIELD', targetEntity: 'Client', targetField: 'zip', payload: { type: 'integer' } },
      { action: 'UPDATE_ENUM', targetEnum: 'Status', payload: { values: ['draft', 'live', 'gone'] } });
    await reset();
    await db.exec(createDatabaseSql(before));
    await db.exec(`INSERT INTO "Customer" ("email", "zip") VALUES ('a@x.com', '560001'); INSERT INTO "Invoice" ("customer_id") SELECT "id" FROM "Customer";`);
    const { sql, warnings } = migrateDatabaseSql(before, after);
    await db.exec(sql);
    expect((await db.query('SELECT "mail", "zip", "status" FROM "Client"')).rows).toEqual([{ mail: 'a@x.com', zip: 560001, status: 'draft' }]);
    expect((await db.query('SELECT 1 FROM "Invoice" JOIN "Client" ON "customer_id" = "Client"."id"')).rows).toHaveLength(1);
    expect(warnings.join()).toContain('Converts "Client.zip"');
    expect(sql).not.toContain('DROP TABLE');
  });

  it('handle two tables that swap names, and warn before deleting data', async () => {
    const before = schema([table('A', id(), field('x')), table('B', id(), field('y'))]);
    const after = structuredClone(before);
    [after.entities[0].name, after.entities[1].name] = ['B', 'A'];
    await expectSameAsFresh(before, after, 'swap');
    const removed = change(before, { action: 'REMOVE_ENTITY', targetEntity: 'A' }, { action: 'REMOVE_FIELD', targetEntity: 'B', targetField: 'y' });
    expect(migrateDatabaseSql(before, removed).warnings).toEqual(['Deletes table "A" and all of its rows.', 'Deletes column "B.y" and its values.']);
  });

  it('count up from the highest existing number when a key becomes automatic', async () => {
    const linked = schema([table('P', field('id', 'integer', { isPrimaryKey: true })), table('C', field('p_id', 'integer', { isPrimaryKey: true }))], [link('P.id', 'C.p_id')]);
    const free = change(linked, { action: 'REMOVE_RELATION', sourceEntity: 'P', targetEntity: 'C' });
    await reset();
    await db.exec(`${createDatabaseSql(linked)} INSERT INTO "P" VALUES (41); INSERT INTO "C" VALUES (41);`);
    await db.exec(migrateDatabaseSql(linked, free).sql);
    expect((await db.query('INSERT INTO "C" DEFAULT VALUES RETURNING *')).rows).toEqual([{ p_id: 42 }]);
  });
});

describe('custom SQL', () => {
  const FUNCTION = `CREATE OR REPLACE FUNCTION touch() RETURNS trigger AS $$ BEGIN NEW."note" := 'CREATE FUNCTION fake()'; RETURN NEW; END; $$ LANGUAGE plpgsql;
    -- CREATE TRIGGER commented BEFORE INSERT ON "X"
    CREATE TRIGGER "set note" BEFORE INSERT ON "Item" FOR EACH ROW EXECUTE FUNCTION touch()`;

  it('finds only what is really created', () => {
    expect(createdObjects(FUNCTION)).toEqual([{ kind: 'ROUTINE', name: 'touch' }, { kind: 'TRIGGER', name: '"set note"', table: '"Item"' }]);
    expect(createdObjects('create procedure public."Do It"(a int) language sql as $x$ select 1 $x$')).toEqual([{ kind: 'ROUTINE', name: 'public."Do It"' }]);
  });

  it('runs after the tables it needs, and survives later changes', async () => {
    const before = schema([table('Item', id(), field('note'))], [], { customSql: [{ id: '1', name: 'touch', targetEntity: 'Item', type: 'TRIGGER', sql: FUNCTION, prompt: '' }] });
    await reset();
    await db.exec(createDatabaseSql(before));
    const insert = async () => (await db.query(`INSERT INTO "Item" ("note") VALUES ('x') RETURNING "note"`)).rows;
    expect(await insert()).toEqual([{ note: 'CREATE FUNCTION fake()' }]);

    const wider = applyActions(before, [{ action: 'ADD_FIELD', targetEntity: 'Item', payload: field('extra', 'string', { nullable: true }) as never }]).ir;
    await db.exec(migrateDatabaseSql(before, wider).sql);
    expect(await insert()).toHaveLength(1);

    const without = applyActions(wider, [{ action: 'REMOVE_CUSTOM_SQL', id: '1' }]).ir;
    await db.exec(migrateDatabaseSql(wider, without).sql);
    expect(await insert()).toEqual([{ note: 'x' }]);
  });
});
