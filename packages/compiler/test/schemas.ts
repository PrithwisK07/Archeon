import type { CanonicalIR, SchemaAction } from '@zero-dollar/ir-core';
import { applyActions } from '@zero-dollar/ir-core';
import { field, id, link, random, schema, table } from '../../ir-core/test/build';

export { field, id, link, random, schema, table };

/** Realistic designs that cover every feature the generator supports. */
export const samples: Record<string, () => CanonicalIR> = {
  'default tables from the canvas': () => schema([table('table_1', id(), field('created_at', 'datetime', { defaultValue: 'now()' })), table('table_2', id(), field('created_at', 'datetime'))], [link('table_1.id', 'table_2.id')]),
  'SQL keywords as names': () => schema([table('User', id(), field('order', 'integer'), field('group')), table('Order', id(), field('user_id', 'uuid'), field('select', 'boolean')), table('Group', id())], [link('User.id', 'Order.user_id')]),
  'two links to one table': () => schema([table('Address', id()), table('Shipment', id(), field('billing_id', 'uuid'), field('shipping_id', 'uuid', { nullable: true }))], [link('Address.id', 'Shipment.billing_id'), link('Address.id', 'Shipment.shipping_id', { onDelete: 'SET NULL' })]),
  'every referential action': () => schema(
    [table('Parent', id()), table('Child', id(), ...['a', 'b', 'c', 'd'].map((n) => field(n, 'uuid', n === 'a' ? {} : { nullable: true })), field('e', 'uuid', { defaultValue: '00000000-0000-4000-8000-000000000000' }))],
    [link('Parent.id', 'Child.a', { onDelete: 'CASCADE', onUpdate: 'RESTRICT' }), link('Parent.id', 'Child.b', { onDelete: 'SET NULL', onUpdate: 'SET NULL' }), link('Parent.id', 'Child.c', { onDelete: 'RESTRICT' }), link('Parent.id', 'Child.d'), link('Parent.id', 'Child.e', { onDelete: 'SET DEFAULT', onUpdate: 'SET DEFAULT' })]),
  'one-to-one, many-to-many and self links': () => schema(
    [table('Student', id(), field('mentor_id', 'uuid', { nullable: true })), table('Course', field('code', 'string', { isPrimaryKey: true })), table('Passport', id(), field('student_id', 'uuid'))],
    [link('Student.id', 'Passport.student_id', { type: 'ONE_TO_ONE' }), { sourceEntity: 'Student', targetEntity: 'Course', type: 'MANY_TO_MANY' }, link('Student.id', 'Student.mentor_id', { onDelete: 'SET NULL' }), { sourceEntity: 'Student', targetEntity: 'Student', type: 'MANY_TO_MANY' }]),
  'composite keys': () => schema(
    [table('Line', field('order_id', 'uuid', { isPrimaryKey: true }), field('no', 'integer', { isPrimaryKey: true }), field('sku')), table('LineNote', id(), field('order_id', 'uuid'), field('line_no', 'integer'), field('text'))],
    [link('Line.order_id', 'LineNote.order_id', { onDelete: 'CASCADE' }), link('Line.no', 'LineNote.line_no', { onDelete: 'CASCADE' })]),
  'every type, default and index': () => {
    const ir = schema([
      table('Thing', field('id', 'integer', { isPrimaryKey: true }), field('text', 'string', { defaultValue: 'it\'s "quoted"\\\n' }), field('count', 'integer', { defaultValue: -5 }), field('price', 'number', { defaultValue: 129.99 }), field('huge', 'number', { defaultValue: 1e21 }), field('tiny', 'number', { defaultValue: 1e-9 }), field('on', 'boolean', { defaultValue: true }), field('ref', 'uuid', { defaultValue: 'uuid()' }), field('at', 'datetime', { defaultValue: '2026-01-31T09:30:00.000Z' }), field('meta', 'json', { defaultValue: '{"a":"it\'s"}' }), field('status', 'string', { enumName: 'Status', defaultValue: 'draft' }), field('email', 'string', { unique: true, nullable: true })),
    ], [], { enums: [{ name: 'Status', values: ['draft', 'live'] }] });
    ir.entities[0].indexes = [{ fields: ['text', 'count'], unique: true }, { fields: ['meta'], type: 'GIN' }, { fields: ['text'], type: 'Hash' }, { fields: ['text'] }, { fields: ['status', 'at'], name: 'by_status' }];
    return ir;
  },
  'very long names': () => {
    const long = (n: string) => n.repeat(58).slice(0, 58);
    return schema([table(long('Aa'), id()), table(long('Bb'), id(), field(long('c'), 'uuid'), field(`${long('c')}x`, 'uuid'))], [link(`${long('Aa')}.id`, `${long('Bb')}.${long('c')}`), link(`${long('Aa')}.id`, `${long('Bb')}.${long('c')}x`)]);
  },
  'names that clash once converted': () => schema([table('OrderItem', id(), field('orders'), field('order_id', 'uuid'), field('order', 'integer')), table('Order', id(), field('orderItems'), field('orderItem'))], [link('Order.id', 'OrderItem.order_id')]),
};

/** A valid random design, reached by the same edits a user could make. */
export function randomSchema(seed: number, start?: CanonicalIR, steps = 60): CanonicalIR {
  const r = random(seed);
  let ir = start ?? schema([table('Alpha', id()), table('Beta', field('id', 'integer', { isPrimaryKey: true }))], [], { enums: [{ name: 'Status', values: ['draft', 'live'] }] });
  const type = () => r.pick(['string', 'integer', 'number', 'boolean', 'uuid', 'datetime', 'json'] as const);
  const options = () => ({ nullable: r.chance(0.5), unique: r.chance(0.2) });
  for (let i = 0; i < steps; i++) {
    const t = r.pick([...ir.entities.map((e) => e.name), 'Alpha']);
    const other = r.pick([...ir.entities.map((e) => e.name), 'Beta']);
    const column = r.pick(ir.entities.find((e) => e.name === t)?.fields.map((f) => f.name) ?? ['id']);
    const fresh = r.pick(['Alpha', 'Beta', 'Gamma', 'OrderItem', 'user']);
    const freshColumn = r.pick(['a', 'b', 'c', 'Total', 'order', 'status', 'parent_id']);
    /** Two columns that could be linked: a unique one, and another of the same type. */
    const linkable = () => {
      const all = ir.entities.flatMap((e) => e.fields.map((f) => ({ e, f })));
      if (all.length === 0) return { sourceEntity: 'Nobody', targetEntity: 'Nobody' };
      const parent = r.pick(all.filter(({ f }) => f.isPrimaryKey || f.unique).concat(all[0]));
      const child = r.pick(all.filter(({ f }) => f.type === parent.f.type && f !== parent.f).concat(all[0]));
      return { sourceEntity: parent.e.name, sourceField: parent.f.name, targetEntity: child.e.name, targetField: child.f.name };
    };
    const rule = () => r.pick(['CASCADE', 'RESTRICT', 'SET NULL', 'SET DEFAULT', undefined] as const);
    const action = r.pick<() => unknown>([
      () => ({ action: 'ADD_ENTITY', payload: { name: fresh, fields: [r.chance(0.5) ? id() : field('id', 'integer', { isPrimaryKey: true }), field(freshColumn, type(), options())] } }),
      () => (r.chance(0.3) ? { action: 'REMOVE_ENTITY', targetEntity: t } : { action: 'UPDATE_FIELD', targetEntity: t, targetField: column, payload: { unique: true } }),
      () => ({ action: 'UPDATE_ENTITY', targetEntity: t, payload: { name: fresh } }),
      () => ({ action: 'UPDATE_ENTITY', targetEntity: t, payload: { indexes: [{ fields: [column], unique: r.chance(0.4) }] } }),
      () => ({ action: 'ADD_FIELD', targetEntity: t, payload: field(freshColumn, type(), options()) }),
      () => ({ action: 'REMOVE_FIELD', targetEntity: t, targetField: column }),
      () => ({ action: 'UPDATE_FIELD', targetEntity: t, targetField: column, payload: r.pick([{ type: type() }, { name: freshColumn }, { isPrimaryKey: r.chance(0.7) }, options(), { enumName: r.chance(0.7) ? 'Status' : null }, { defaultValue: r.pick(['draft', 5, true, 'now()', null]) }]) }),
      () => ({ action: 'UPDATE_ENUM', targetEnum: 'Status', payload: { values: r.pick([['draft', 'live'], ['draft', 'live', 'gone'], ['live', 'draft']]) } }),
      () => ({ action: 'ADD_RELATION', payload: { sourceEntity: t, targetEntity: other, type: r.pick(['ONE_TO_ONE', 'ONE_TO_MANY', 'MANY_TO_MANY']), onDelete: rule(), onUpdate: rule() } }),
      () => ({ action: 'ADD_RELATION', payload: { ...linkable(), type: r.pick(['ONE_TO_ONE', 'ONE_TO_MANY']), onDelete: rule() } }),
      () => ({ action: 'ADD_RELATION', payload: { ...linkable(), type: 'ONE_TO_MANY' } }),
      () => ({ action: 'UPDATE_FIELD', targetEntity: t, targetField: column, payload: { isPrimaryKey: true } }),
      () => ({ action: 'ADD_FIELD', targetEntity: t, payload: field(freshColumn, r.pick(['uuid', 'integer', 'string'] as const), options()) }),
      () => ({ action: 'UPDATE_RELATION', sourceEntity: t, targetEntity: other, payload: { type: r.pick(['ONE_TO_ONE', 'ONE_TO_MANY']), onDelete: rule() } }),
      () => ({ action: 'REMOVE_RELATION', sourceEntity: t, targetEntity: r.chance(0.3) ? other : 'Nobody' }),
    ])();
    try {
      ir = applyActions(ir, [action as SchemaAction]).ir;
    } catch {
      // Refused edits are part of using the editor.
    }
  }
  return ir;
}
