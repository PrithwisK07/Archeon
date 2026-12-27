import { describe, expect, it } from 'vitest';
import { deleteRows, findRowIssues, insertRow, updateRow, type CanonicalIR, type ReferentialAction } from '../src';
import { field, id, link, schema, table } from './build';

const [A, B, C] = ['a', 'b', 'c'].map((c) => `${c.repeat(8)}-0000-4000-8000-000000000000`);
const rowsOf = (ir: CanonicalIR, name: string) => ir.entities.find((e) => e.name === name)!.seedData;

function shop(rules: { onDelete?: ReferentialAction; onUpdate?: ReferentialAction } = {}, nullable = false) {
  let ir = schema(
    [table('Customer', id(), field('email', 'string', { unique: true })), table('Invoice', id(), field('customer_id', 'uuid', { nullable }))],
    [link('Customer.id', 'Invoice.customer_id', rules)]
  );
  ir = insertRow(ir, 'Customer', { id: A, email: 'a@x.com' }).ir;
  return insertRow(ir, 'Invoice', { id: B, customer_id: A }).ir;
}

describe('inserting', () => {
  it.each<[string, Record<string, unknown>, number, RegExp]>([
    ['a missing required value', { id: C }, 400, /customer_id is required/],
    ['a value of the wrong type', { id: C, customer_id: 'banana' }, 400, /must be a UUID/],
    ['a link to nothing', { id: C, customer_id: C }, 409, /No "Customer" row/],
    ['a repeated key', { id: B, customer_id: A }, 409, /already has this id/],
  ])('refuses %s', (_name, values, status, message) => {
    expect(() => insertRow(shop(), 'Invoice', values)).toThrow(message);
    try {
      insertRow(shop(), 'Invoice', values);
    } catch (error) {
      expect(error).toMatchObject({ status });
    }
  });

  it('fills defaults, counts up number keys and allows empty text', () => {
    const ir = schema([table('Log', field('id', 'integer', { isPrimaryKey: true }), field('text'), field('level', 'integer', { defaultValue: 3 }), field('note', 'string', { nullable: true }))]);
    const first = insertRow(ir, 'Log', { text: '' });
    expect(first.row).toEqual({ id: 1, text: '', level: 3, note: null });
    expect(insertRow(first.ir, 'Log', { text: 'x' }).row.id).toBe(2);
  });

  it('treats billing and shipping links independently', () => {
    let ir = schema([table('Address', id()), table('Shipment', id(), field('billing_id', 'uuid'), field('shipping_id', 'uuid'))], [
      link('Address.id', 'Shipment.billing_id'), link('Address.id', 'Shipment.shipping_id')]);
    ir = insertRow(insertRow(ir, 'Address', { id: A }).ir, 'Address', { id: B }).ir;
    expect(() => insertRow(ir, 'Shipment', { billing_id: A, shipping_id: B })).not.toThrow();
  });
});

describe('referential actions', () => {
  it('RESTRICT keeps the row, CASCADE removes dependents, SET NULL clears them', () => {
    expect(() => deleteRows(shop(), 'Customer', [0])).toThrow(/1 row in "Invoice" still use/);
    const cascade = deleteRows(shop({ onDelete: 'CASCADE' }), 'Customer', [0]);
    expect([rowsOf(cascade.ir, 'Invoice'), cascade.cascaded]).toEqual([[], 1]);
    expect(rowsOf(deleteRows(shop({ onDelete: 'SET NULL' }, true), 'Customer', [0]).ir, 'Invoice')).toEqual([{ id: B, customer_id: null }]);
  });

  it('follows the update rule instead of always cascading', () => {
    expect(rowsOf(updateRow(shop(), 'Customer', 0, { id: C }).ir, 'Invoice')).toEqual([{ id: B, customer_id: C }]);
    expect(() => updateRow(shop({ onUpdate: 'RESTRICT' }), 'Customer', 0, { id: C })).toThrow(/still use/);
  });

  it('handles rows that link to each other in a circle', () => {
    let ir = schema([table('Node', id(), field('next_id', 'uuid', { nullable: true }))], [link('Node.id', 'Node.next_id', { onDelete: 'CASCADE' })]);
    ir = insertRow(ir, 'Node', { id: A }).ir;
    ir = insertRow(ir, 'Node', { id: B, next_id: A }).ir;
    ir = updateRow(ir, 'Node', 0, { next_id: B }).ir;
    expect(rowsOf(deleteRows(ir, 'Node', [0]).ir, 'Node')).toEqual([]);
  });

  it('never changes its input, even on failure', () => {
    const ir = shop();
    const before = JSON.stringify(ir);
    expect(() => deleteRows(ir, 'Customer', [0])).toThrow();
    updateRow(ir, 'Customer', 0, { id: C });
    expect(JSON.stringify(ir)).toBe(before);
  });
});

it('reports rows that a schema change made invalid, without touching them', () => {
  const ir = shop();
  ir.entities[1].seedData = [{ id: B, customer_id: C }];
  expect(findRowIssues(ir)).toEqual([{ table: 'Invoice', row: 0, columns: ['customer_id'], message: 'No "Customer" row has this customer_id.' }]);
  expect(rowsOf(ir, 'Invoice')).toEqual([{ id: B, customer_id: C }]);
});
