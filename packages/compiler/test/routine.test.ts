import { describe, expect, it } from 'vitest';
import { routineProblem, unknownNames } from '../src';
import { field, id, schema, table } from './schemas';

const fn = (sql: string, name = 'log_it', type: 'FUNCTION' | 'TRIGGER' | 'STORED_PROCEDURE' = 'FUNCTION') => ({ id: '1', name, type, sql });
const body = `RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN DELETE FROM "Old"; DROP TABLE x; RETURN NEW; END $$;`;

describe('routineProblem', () => {
  it('accepts routines with the shown name, however they are written', () => {
    expect(routineProblem(fn(`CREATE FUNCTION log_it() ${body}`))).toBeNull();
    expect(routineProblem(fn(`-- note; here\ncreate or replace function public."log_it"() ${body}`))).toBeNull();
    expect(routineProblem(fn(`CREATE FUNCTION f() ${body} CREATE TRIGGER "log_it" AFTER INSERT ON "User" FOR EACH ROW EXECUTE FUNCTION f();`, 'log_it', 'TRIGGER'))).toBeNull();
    expect(routineProblem(fn(`CREATE PROCEDURE log_it() LANGUAGE sql AS $$ SELECT 1 $$`, 'log_it', 'STORED_PROCEDURE'))).toBeNull();
  });

  it('refuses statements that act on the database', () => {
    expect(routineProblem(fn(`CREATE FUNCTION log_it() ${body} DROP TABLE "User";`))).toContain('DROP TABLE "User"');
    expect(routineProblem(fn('Sure! Here is the function you asked for'))).toContain('can only create');
  });

  it('refuses another name, another kind and a name in use', () => {
    expect(routineProblem(fn(`CREATE FUNCTION other() ${body}`))).toContain('named "log_it"');
    expect(routineProblem(fn(`CREATE FUNCTION log_it() ${body}`, 'log_it', 'TRIGGER'))).toContain('a trigger named');
    expect(routineProblem(fn(`CREATE FUNCTION log_it() ${body}`, 'log_it', 'STORED_PROCEDURE'))).toContain('not a function');
    const existing = { ...fn(`CREATE FUNCTION LOG_IT() ${body}`), id: '2', name: 'LOG_IT', prompt: '' };
    expect(routineProblem(fn(`CREATE FUNCTION log_it() ${body}`), [existing])).toContain('already creates');
  });
});

it('finds names that are not in the design, also inside bodies', () => {
  const ir = schema([table('User', id(), field('email'))]);
  const sql = (from: string) => `CREATE FUNCTION "f"() RETURNS text LANGUAGE plpgsql AS $$ -- "Comment"
    BEGIN RAISE NOTICE '"text"'; RETURN (SELECT "email" AS "result" FROM ${from}); END $$;`;
  expect(unknownNames(sql('"User"'), ir)).toEqual([]);
  expect(unknownNames(sql('"Users"'), ir)).toEqual(['Users']);
});
