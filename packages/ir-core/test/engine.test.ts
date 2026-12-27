import { describe, expect, it } from 'vitest';
import {
  LLMResponseSchema,
  applyActions,
  findRequiredCycles,
  foreignKeysOf,
  normalizeIR,
  renameQuotedIdentifier,
  tableContract,
  validateIR,
  type CanonicalIR,
  type SchemaAction,
} from '../src';
import { field, id, link, random, schema, table } from './build';

const customer = () => table('Customer', id(), field('email'));
const invoice = () => table('Invoice', id(), field('customer_id', 'uuid'), field('total', 'number'));
const shop = () => schema([customer(), invoice()], [link('Customer.id', 'Invoice.customer_id')]);
const apply = (ir: CanonicalIR, ...actions: unknown[]) => applyActions(ir, actions as SchemaAction[]);
const columns = (ir: CanonicalIR, name: string) => ir.entities.find((e) => e.name === name)!.fields.map((f) => f.name);

describe('relation direction', () => {
  const expected = expect.objectContaining({ parent: 'Customer', child: 'Invoice', childColumns: ['customer_id'] });

  it('means the same thing whichever way it was drawn', () => {
    const forward = schema([customer(), invoice()], [link('Customer.id', 'Invoice.customer_id')]);
    const backward = schema([customer(), invoice()], [link('Invoice.customer_id', 'Customer.id')]);
    expect(foreignKeysOf(forward)).toEqual([expected]);
    expect(foreignKeysOf(backward)).toEqual([expected]);
  });

  it('keeps the key on the dependent side of a one-to-one relation', () => {
    const profile = table('Profile', id(), field('customer_id', 'uuid'));
    for (const relation of [
      link('Customer.id', 'Profile.customer_id', { type: 'ONE_TO_ONE' }),
      link('Profile.customer_id', 'Customer.id', { type: 'ONE_TO_ONE' }),
    ]) {
      const ir = schema([customer(), structuredClone(profile)], [relation]);
      expect(foreignKeysOf(ir)[0]).toMatchObject({ parent: 'Customer', child: 'Profile' });
      expect(ir.entities[1].fields[1].unique).toBe(true);
      expect(validateIR(ir)).toEqual([]);
    }
  });

  it('finds the holder when the foreign key is itself part of a primary key', () => {
    const enrollment = table('Enrollment', field('student_id', 'uuid', { isPrimaryKey: true }), field('course_id', 'uuid', { isPrimaryKey: true }));
    const ir = schema([table('Student', id()), table('Course', id()), enrollment], [
      link('Enrollment.student_id', 'Student.id'),
      link('Course.id', 'Enrollment.course_id'),
    ]);
    expect(foreignKeysOf(ir).map((k) => `${k.child}>${k.parent}`)).toEqual(['Enrollment>Student', 'Enrollment>Course']);
  });
});

describe('separate and composite keys', () => {
  it('keeps two links to the same table apart', () => {
    const ir = schema(
      [table('Address', id()), table('Shipment', id(), field('billing_id', 'uuid'), field('shipping_id', 'uuid'))],
      [link('Address.id', 'Shipment.billing_id'), link('Address.id', 'Shipment.shipping_id')]
    );
    expect(foreignKeysOf(ir).map((k) => k.childColumns)).toEqual([['billing_id'], ['shipping_id']]);
    expect(validateIR(ir)).toEqual([]);
  });

  const line = () => table('Line', field('order_id', 'uuid', { isPrimaryKey: true }), field('no', 'integer', { isPrimaryKey: true }));
  it('joins the columns of a composite key into one constraint', () => {
    const note = table('Note', id(), field('order_id', 'uuid'), field('line_no', 'integer'));
    const ir = schema([line(), note], [link('Line.order_id', 'Note.order_id'), link('Line.no', 'Note.line_no')]);
    expect(foreignKeysOf(ir)).toHaveLength(1);
    expect(foreignKeysOf(ir)[0].childColumns).toEqual(['order_id', 'line_no']);
    expect(validateIR(ir)).toEqual([]);
  });

  it('extends a link to one column of a composite key to the whole key', () => {
    const ir = schema([line(), table('Note', id(), field('order_id', 'uuid'))]);
    const next = apply(ir, { action: 'ADD_RELATION', payload: link('Line.order_id', 'Note.order_id') });
    expect(foreignKeysOf(next.ir)).toEqual([
      expect.objectContaining({ parentColumns: ['order_id', 'no'], childColumns: ['order_id', 'line_no'] }),
    ]);
    expect(next.notes.join()).toContain('Note.line_no');
  });
});

describe('relations the AI leaves incomplete', () => {
  const blog = () => schema([customer(), table('Post', id(), field('title'))]);

  // Regression: this used to make Post.title the foreign key.
  it('adds a proper column instead of guessing one', () => {
    const { ir, notes } = apply(blog(), { action: 'ADD_RELATION', payload: { sourceEntity: 'Customer', targetEntity: 'Post', type: 'ONE_TO_MANY' } });
    expect(foreignKeysOf(ir)[0].childColumns).toEqual(['customer_id']);
    expect(ir.entities[1].fields.at(-1)).toMatchObject({ name: 'customer_id', type: 'uuid', nullable: false });
    expect(notes.join()).toContain('customer_id');
  });

  it('uses a matching column that already exists', () => {
    const ir = schema([customer(), table('Post', id(), field('customerId', 'uuid'))]);
    const result = apply(ir, { action: 'ADD_RELATION', payload: { sourceEntity: 'Customer', targetEntity: 'Post', type: 'ONE_TO_MANY' } });
    expect(columns(result.ir, 'Post')).toEqual(['id', 'customerId']);
  });

  it('turns many-to-many into a join table', () => {
    const { ir } = apply(schema([table('Student', id()), table('Course', id(), field('title'))]), {
      action: 'ADD_RELATION', payload: { sourceEntity: 'Student', targetEntity: 'Course', type: 'MANY_TO_MANY' },
    });
    expect(columns(ir, 'StudentCourse')).toEqual(['student_id', 'course_id']);
    expect(columns(ir, 'Course')).toEqual(['id', 'title']);
    expect(foreignKeysOf(ir)).toHaveLength(2);
    expect(validateIR(ir)).toEqual([]);
  });

  // Regression: the second join table reused the constraint IDs of the first, renamed one.
  it('keeps links apart after a join table is renamed and another is added', () => {
    const many = { action: 'ADD_RELATION', payload: { sourceEntity: 'A', targetEntity: 'B', type: 'MANY_TO_MANY' } };
    const { ir } = apply(apply(schema([table('A', id()), table('B', id())]), many).ir, { action: 'UPDATE_ENTITY', targetEntity: 'AB', payload: { name: 'Link' } }, many);
    expect(foreignKeysOf(ir).map((k) => `${k.child}.${k.childColumns}`)).toEqual(['Link.a_id', 'Link.b_id', 'AB.a_id', 'AB.b_id']);
  });

  it('supports a table that links to itself, once or many times', () => {
    const ir = schema([table('Person', id())]);
    const tree = apply(ir, { action: 'ADD_RELATION', payload: { sourceEntity: 'Person', targetEntity: 'Person', type: 'ONE_TO_MANY' } }).ir;
    expect(tree.entities[0].fields[1]).toMatchObject({ name: 'parent_id', nullable: true });
    const friends = apply(ir, { action: 'ADD_RELATION', payload: { sourceEntity: 'Person', targetEntity: 'Person', type: 'MANY_TO_MANY' } }).ir;
    expect(columns(friends, 'PersonPerson')).toEqual(['person_id', 'related_person_id']);
  });
});

describe('no silent no-ops', () => {
  const ir = () => schema([customer(), invoice()], [link('Customer.id', 'Invoice.customer_id')], {
    enums: [{ name: 'Status', values: ['draft', 'paid'] }],
    endpoints: [{ path: '/reports', method: 'GET', middlewares: [] }],
  });

  it.each<[string, object]>([
    ['REMOVE_ENTITY', { targetEntity: 'Nope' }],
    ['UPDATE_ENTITY', { targetEntity: 'Nope', payload: { name: 'X' } }],
    ['ADD_FIELD', { targetEntity: 'Nope', payload: field('x') }],
    ['REMOVE_FIELD', { targetEntity: 'Customer', targetField: 'nope' }],
    ['UPDATE_FIELD', { targetEntity: 'Customer', targetField: 'nope', payload: { nullable: true } }],
    ['UPDATE_FIELD', { targetEntity: 'Nope', targetField: 'x', payload: { nullable: true } }],
    ['REMOVE_ENUM', { targetEnum: 'Nope' }],
    ['UPDATE_ENUM', { targetEnum: 'Nope', payload: { values: ['a'] } }],
    ['REMOVE_RELATION', { sourceEntity: 'Customer', targetEntity: 'Customer' }],
    ['UPDATE_RELATION', { sourceEntity: 'Customer', targetEntity: 'Customer', payload: { onDelete: 'CASCADE' } }],
    ['REMOVE_ENDPOINT', { targetPath: '/nope', targetMethod: 'GET' }],
    ['UPDATE_ENDPOINT', { targetPath: '/nope', targetMethod: 'GET', payload: { path: '/x' } }],
  ])('%s fails when its target is missing', (action, rest) => {
    expect(() => apply(ir(), { action, ...rest })).toThrow(/does not exist|no such/);
  });

  it('applies every enum and endpoint action', () => {
    const next = apply(
      ir(),
      { action: 'ADD_ENUM', payload: { name: 'Role', values: ['a'] } },
      { action: 'UPDATE_FIELD', targetEntity: 'Customer', targetField: 'email', payload: { enumName: 'Role' } },
      { action: 'UPDATE_ENUM', targetEnum: 'Role', payload: { name: 'Rank', values: ['a', 'b'] } },
      { action: 'REMOVE_ENUM', targetEnum: 'Status' },
      { action: 'UPDATE_ENDPOINT', targetPath: '/reports', targetMethod: 'GET', payload: { path: '/daily' } }
    ).ir;
    expect(next.enums).toEqual([{ name: 'Rank', values: ['a', 'b'] }]);
    expect(next.entities[0].fields[1].enumName).toBe('Rank');
    expect(next.endpoints[0].path).toBe('/daily');
    expect(() => apply(next, { action: 'REMOVE_ENUM', targetEnum: 'Rank' })).toThrow(/still used by Customer.email/);
  });

  it('finds a relation without column names, and asks when there are several', () => {
    const next = apply(ir(), { action: 'UPDATE_RELATION', sourceEntity: 'Invoice', targetEntity: 'Customer', payload: { onDelete: 'CASCADE' } }).ir;
    expect(foreignKeysOf(next)[0].onDelete).toBe('CASCADE');
    const twice = apply(ir(), { action: 'ADD_FIELD', targetEntity: 'Invoice', payload: field('payer_id', 'uuid') }, { action: 'ADD_RELATION', payload: link('Customer.id', 'Invoice.payer_id') }).ir;
    expect(() => apply(twice, { action: 'REMOVE_RELATION', sourceEntity: 'Customer', targetEntity: 'Invoice' })).toThrow(/Say which column/);
  });
});

describe('renames and removals', () => {
  it('follows a renamed column through relations, indexes and rows', () => {
    const base = shop();
    base.entities[1].indexes = [{ fields: ['customer_id', 'total'] }];
    base.entities[1].seedData = [{ id: '1', customer_id: 'c', total: 5 }];
    const next = apply(base, { action: 'UPDATE_FIELD', targetEntity: 'Invoice', targetField: 'customer_id', payload: { name: 'client_id' } }).ir;
    expect(foreignKeysOf(next)[0].childColumns).toEqual(['client_id']);
    expect(next.entities[1].indexes![0].fields).toEqual(['client_id', 'total']);
    expect(next.entities[1].seedData).toEqual([{ id: '1', client_id: 'c', total: 5 }]);
  });

  it('follows a renamed table into attached SQL, but not into text', () => {
    expect(renameQuotedIdentifier(`UPDATE "Customer" SET x = '"Customer"' FROM "CustomerLog"`, 'Customer', 'Client')).toBe(
      `UPDATE "Client" SET x = '"Customer"' FROM "CustomerLog"`
    );
    const base = shop();
    base.customSql = [{ id: '1', name: 'trg', targetEntity: 'Customer', type: 'TRIGGER', sql: 'ON "Customer"', prompt: '' }];
    const next = apply(base, { action: 'UPDATE_ENTITY', targetEntity: 'Customer', payload: { name: 'Client' } }).ir;
    expect(next.customSql![0]).toMatchObject({ targetEntity: 'Client', sql: 'ON "Client"' });
    expect(apply(next, { action: 'REMOVE_ENTITY', targetEntity: 'Client' }).ir.customSql).toEqual([]);
  });

  it('keeps foreign keys the same type as the key they copy', () => {
    const next = apply(shop(), { action: 'UPDATE_FIELD', targetEntity: 'Customer', targetField: 'id', payload: { type: 'integer' } });
    expect(next.ir.entities[1].fields[1].type).toBe('integer');
    expect(next.notes.join()).toContain('Invoice.customer_id');
  });

  it('changes only what a patch mentions', () => {
    const ir = schema([table('Customer', id(), field('email', 'string', { nullable: true, unique: true, defaultValue: 'x' }))]);
    const next = apply(ir, { action: 'UPDATE_FIELD', targetEntity: 'Customer', targetField: 'email', payload: { name: 'mail' } }).ir;
    expect(next.entities[0].fields[1]).toMatchObject({ name: 'mail', nullable: true, unique: true, defaultValue: 'x' });
  });
});

describe('validation', () => {
  it.each(['User', 'Order', 'Group'])('allows a table called %s and a column called key', (name) => {
    expect(() => apply(schema([]), { action: 'ADD_ENTITY', payload: { name, fields: [id(), field('key'), field('order', 'integer')] } })).not.toThrow();
  });

  it.each<[string, () => CanonicalIR, RegExp]>([
    ['reserved table name', () => schema([table('class', id())]), /reserved by Prisma/],
    ['no primary key', () => schema([table('Log', field('text'))]), /needs a primary key/],
    ['decimal key', () => { const s = schema([table('Log', id())]); s.entities[0].fields[0].type = 'number'; return s; }, /cannot be of type number/],
    ['SET NULL on a required column', () => schema([customer(), invoice()], [link('Customer.id', 'Invoice.customer_id', { onDelete: 'SET NULL' })]), /cannot use SET NULL/],
    ['SET DEFAULT without a default', () => schema([customer(), invoice()], [link('Customer.id', 'Invoice.customer_id', { onDelete: 'SET DEFAULT' })]), /has no default/],
    ['foreign key to a column that is not unique', () => schema([customer(), table('Invoice', id(), field('mail'))], [link('Customer.email', 'Invoice.mail')]), /unique column of Customer/],
    ['foreign key of another type', () => schema([customer(), table('Invoice', id(), field('customer_id', 'string'))], [link('Customer.id', 'Invoice.customer_id')]), /must have the same type/],
    ['one column for two parents', () => schema([customer(), table('Vendor', id()), invoice()], [link('Customer.id', 'Invoice.customer_id'), link('Vendor.id', 'Invoice.customer_id')]), /already references Customer/],
    ['index on a missing column', () => { const s = shop(); s.entities[0].indexes = [{ fields: ['ghost'] }]; return s; }, /ghost, which does not exist/],
    ['GIN index on text', () => { const s = shop(); s.entities[0].indexes = [{ fields: ['email'], type: 'GIN' }]; return s; }, /only works on json/],
    ['bad default', () => schema([table('A', id(), field('n', 'integer', { defaultValue: 'abc' }))]), /default of "A.n" must be a whole number/],
    ['default outside the enum', () => schema([table('A', id(), field('s', 'string', { enumName: 'Status', defaultValue: 'gone' }))], [], { enums: [{ name: 'Status', values: ['draft'] }] }), /must be one of: draft/],
    ['endpoint on a generated path', () => schema([customer()], [], { endpoints: [{ path: '/v1/x', method: 'GET', middlewares: [] }] }), /clashes with a generated route/],
  ])('reports: %s', (_name, build, message) => {
    expect(validateIR(build()).map((i) => i.message).join('\n')).toMatch(message);
  });

  it('refuses new problems but lets a broken project be repaired step by step', () => {
    const broken = schema([table('class', id()), table('enum', id()), customer()]);
    expect(validateIR(broken)).toHaveLength(2);
    const step = apply(broken, { action: 'UPDATE_ENTITY', targetEntity: 'class', payload: { name: 'Course' } }).ir;
    expect(validateIR(step)).toHaveLength(1);
    expect(() => apply(step, { action: 'ADD_FIELD', targetEntity: 'Customer', payload: field('email') })).toThrow(/two columns named/);
  });

  it('finds tables that can never be filled', () => {
    const ir = schema(
      [table('A', id(), field('b_id', 'uuid')), table('B', id(), field('a_id', 'uuid'))],
      [link('A.id', 'B.a_id'), link('B.id', 'A.b_id')]
    );
    expect(findRequiredCycles(ir)).toHaveLength(1);
    expect(findRequiredCycles(shop())).toEqual([]);
  });
});

describe('actions from the AI', () => {
  const parse = (...actions: object[]) => LLMResponseSchema.safeParse({ reasoning: '', actions });

  it('rejects settings that are not supported instead of dropping them', () => {
    const result = parse({ action: 'ADD_FIELD', targetEntity: 'A', payload: { name: 'x', type: 'string', maxLength: 5 } });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error)).toContain('maxLength');
    expect(parse({ action: 'UPDATE_PROJECT_CONFIG', payload: { database: 'mysql' } }).success).toBe(false);
  });
  it('cannot replace all columns of a table', () => {
    expect(parse({ action: 'UPDATE_ENTITY', targetEntity: 'A', payload: { fields: [] } }).success).toBe(false);
  });
  it('does not add defaults to a patch', () => {
    const result = parse({ action: 'UPDATE_FIELD', targetEntity: 'A', targetField: 'x', payload: { name: 'y' } });
    expect(result.data!.actions[0]).toMatchObject({ payload: { name: 'y' } });
    expect(Object.keys((result.data!.actions[0] as { payload: object }).payload)).toEqual(['name']);
  });
  it('treats a column called id as the key when none is marked', () => {
    const { data } = parse({ action: 'ADD_ENTITY', payload: { name: 'A', fields: [{ name: 'id', type: 'uuid' }] } });
    expect(applyActions(schema([]), data!.actions).ir.entities[0].fields[0].isPrimaryKey).toBe(true);
  });
  it('may use tables created later in the same batch', () => {
    const { ir } = apply(schema([]),
      { action: 'ADD_RELATION', payload: { sourceEntity: 'A', targetEntity: 'B', type: 'ONE_TO_MANY' } },
      { action: 'ADD_ENTITY', payload: table('B', id()) },
      { action: 'ADD_ENTITY', payload: table('A', id()) });
    expect(foreignKeysOf(ir)[0]).toMatchObject({ parent: 'A', child: 'B' });
  });
  it('applies all actions or none', () => {
    const base = shop();
    const before = JSON.stringify(base);
    expect(() => apply(base, { action: 'REMOVE_ENTITY', targetEntity: 'Invoice' }, { action: 'REMOVE_ENTITY', targetEntity: 'Nope' })).toThrow();
    expect(JSON.stringify(base)).toBe(before);
  });
});

describe('projects saved by older versions', () => {
  it('restores a key that connecting two ids removed', () => {
    const { ir, changes } = normalizeIR({ entities: [table('A', id()), table('B', field('id', 'uuid'))] });
    expect(ir.entities[1].fields[0].isPrimaryKey).toBe(true);
    expect(changes.join()).toContain('Restored');
  });
  it('folds both ways of marking a composite key into one', () => {
    const { ir } = normalizeIR({ entities: [{ ...table('E', field('a', 'uuid'), field('b', 'uuid')), primaryKey: ['a', 'b'] }] });
    expect(ir.entities[0].fields.every((f) => f.isPrimaryKey)).toBe(true);
    expect(ir.entities[0]).not.toHaveProperty('primaryKey');
  });
  it('accepts unsupported old settings, empty projects and dangling relations', () => {
    const { ir } = normalizeIR({
      config: { framework: 'nestjs', database: 'mysql', authProviders: [] } as never,
      entities: [customer()], relations: [link('Customer.id', 'Gone.x')],
      endpoints: [{ path: '/job', method: 'CRON_JOB', middlewares: ['x'] } as never],
    });
    expect(ir.config).toEqual({ framework: 'express', database: 'postgresql', authProviders: ['jwt'] });
    expect([ir.relations, ir.endpoints]).toEqual([[], []]);
    expect(validateIR(normalizeIR(null).ir)).toEqual([]);
  });
});

describe('API policy', () => {
  it('hides secrets and protects privilege columns unless told otherwise', () => {
    const ir = schema([table('User', id(), field('passwordHash'), field('is_admin', 'boolean'), field('role'), field('tokenCount', 'integer', { hidden: false }), field('name'))]);
    const flags = Object.fromEntries(tableContract(ir, 'User').columns.map((c) => [c.name, [c.hidden, c.adminOnly]]));
    expect(flags).toEqual({
      id: [false, false], passwordHash: [true, false], is_admin: [false, true], role: [false, true], tokenCount: [false, false], name: [false, false],
    });
  });
});

describe('determinism', () => {
  /** Random but repeatable batches, including many that must be refused. */
  function randomActions(r: ReturnType<typeof random>, ir: CanonicalIR): SchemaAction[] {
    const names = [...ir.entities.map((e) => e.name), 'A', 'B', 'C', 'Ghost'];
    const fieldOf = (t: string) => r.pick([...(ir.entities.find((e) => e.name === t)?.fields.map((f) => f.name) ?? []), 'x', 'ghost']);
    const type = () => r.pick(['string', 'integer', 'number', 'boolean', 'uuid', 'datetime', 'json'] as const);
    return Array.from({ length: 1 + r.int(2) }, (): SchemaAction => {
      const [a, b] = [r.pick(names), r.pick(names)];
      return r.pick<() => SchemaAction>([
        () => ({ action: 'ADD_ENTITY', payload: { name: a, fields: [id(), field(r.pick(['x', 'y']), type())] as never } }),
        () => ({ action: 'REMOVE_ENTITY', targetEntity: a }),
        () => ({ action: 'UPDATE_ENTITY', targetEntity: a, payload: { name: r.pick(['A', 'B', 'D']) } }),
        () => ({ action: 'ADD_FIELD', targetEntity: a, payload: field(r.pick(['x', 'y', 'z']), type(), { nullable: r.chance(0.5) }) as never }),
        () => ({ action: 'REMOVE_FIELD', targetEntity: a, targetField: fieldOf(a) }),
        () => ({ action: 'UPDATE_FIELD', targetEntity: a, targetField: fieldOf(a), payload: r.pick([{ type: type() }, { name: 'renamed' }, { isPrimaryKey: true }, { unique: true }, { nullable: true }]) }),
        () => ({ action: 'ADD_RELATION', payload: { sourceEntity: a, targetEntity: b, type: r.pick(['ONE_TO_ONE', 'ONE_TO_MANY', 'MANY_TO_MANY']), onDelete: r.pick(['CASCADE', 'SET NULL', 'RESTRICT', undefined]) } }),
        () => ({ action: 'UPDATE_RELATION', sourceEntity: a, targetEntity: b, payload: { type: r.pick(['ONE_TO_ONE', 'ONE_TO_MANY', 'MANY_TO_MANY']) } }),
        () => ({ action: 'REMOVE_RELATION', sourceEntity: a, targetEntity: b }),
      ])();
    });
  }

  it('gives the same valid result every time, over 6,000 random batches', () => {
    let accepted = 0;
    for (let seed = 0; seed < 100; seed++) {
      const r = random(seed);
      let ir = schema([table('A', id()), table('B', id())]);
      for (let step = 0; step < 60; step++) {
        const actions = randomActions(r, ir);
        const before = JSON.stringify(ir);
        let result: CanonicalIR;
        try {
          result = applyActions(ir, actions).ir;
        } catch (error) {
          expect((error as Error).name).toBe('SchemaRuleError');
          expect(JSON.stringify(ir)).toBe(before);
          continue;
        }
        accepted++;
        expect(JSON.stringify(ir)).toBe(before);
        expect(applyActions(ir, actions).ir).toEqual(result);
        expect(validateIR(result)).toEqual([]);
        expect(normalizeIR(result)).toEqual({ ir: result, changes: [] });
        ir = result;
      }
    }
    expect(accepted).toBeGreaterThan(500);
  });
});
