import { describe, expect, it } from 'vitest';
import { applyActions, findRowIssues, normalizeIR, type CanonicalIR } from '@zero-dollar/ir-core';
import { field, id, link, schema, table } from '../../../../packages/ir-core/test/build';
import { carryRows, editCell, repairRows, seedTable } from './sampleData';

const rows = (ir: CanonicalIR, name: string) => ir.entities.find((e) => e.name === name)!.seedData ?? [];
const shop = () =>
  schema(
    [
      table('Customer', id(), field('email', 'string', { unique: true })),
      table('Product', field('sku', 'string', { isPrimaryKey: true }), field('price', 'number')),
      table('Counter', field('id', 'integer', { isPrimaryKey: true }), field('status', 'string', { enumName: 'Status' })),
      table('Invoice', id(), field('customer_id', 'uuid'), field('created_at', 'datetime'), field('updated_at', 'datetime')),
      table('Profile', id(), field('customer_id', 'uuid')),
      table('InvoiceItem', field('invoice_id', 'uuid', { isPrimaryKey: true }), field('sku', 'string', { isPrimaryKey: true }), field('qty', 'integer')),
    ],
    [
      link('Customer.id', 'Invoice.customer_id'),
      link('Customer.id', 'Profile.customer_id', { type: 'ONE_TO_ONE' }),
      link('Invoice.id', 'InvoiceItem.invoice_id', { onDelete: 'CASCADE' }),
      link('Product.sku', 'InvoiceItem.sku'),
    ],
    { enums: [{ name: 'Status', values: ['open', 'closed'] }] }
  );

describe('seeding', () => {
  it('fills every table with rows that meet every constraint', () => {
    let ir = shop();
    for (const { name } of ir.entities) {
      const result = seedTable(ir, name, 10);
      expect([name, result.added]).toEqual([name, 10]);
      ir = result.ir;
    }
    expect(findRowIssues(ir)).toEqual([]);
    expect(rows(ir, 'Counter').map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(Object.keys(rows(ir, 'Product')[0])).toEqual(['sku', 'price']);
    for (const r of rows(ir, 'Invoice')) expect(String(r.updated_at) > String(r.created_at)).toBe(true);
  });

  it('gives the same rows every time', () => {
    expect(seedTable(shop(), 'InvoiceItem', 5)).toEqual(seedTable(shop(), 'InvoiceItem', 5));
  });

  it('stops when no more valid rows exist', () => {
    const ir = schema([table('Flag', field('name', 'string', { isPrimaryKey: true, enumName: 'OnOff' }))], [], { enums: [{ name: 'OnOff', values: ['on', 'off'] }] });
    expect(seedTable(ir, 'Flag', 5).added).toBe(2);
  });

  it('copes with tables that link to themselves', () => {
    const ir = schema([table('Person', id(), field('boss_id', 'uuid', { nullable: true }))], [link('Person.id', 'Person.boss_id')]);
    const result = seedTable(ir, 'Person', 6);
    expect([result.added, findRowIssues(result.ir)]).toEqual([6, []]);
  });
});

describe('schema changes with rows', () => {
  const change = (ir: CanonicalIR, ...actions: unknown[]) => carryRows(applyActions(ir, actions as never).ir);

  it('keeps typed data, fills new columns and converts types', () => {
    let ir = schema([{ ...table('Customer', id(), field('email'), field('zip')), seedData: [{ id: 'a'.repeat(8) + '-0000-4000-8000-000000000000', email: 'real@x.com', zip: '560001' }] }]);
    ir = change(ir,
      { action: 'UPDATE_FIELD', targetEntity: 'Customer', targetField: 'email', payload: { name: 'mail' } },
      { action: 'UPDATE_FIELD', targetEntity: 'Customer', targetField: 'zip', payload: { type: 'integer' } },
      { action: 'ADD_FIELD', targetEntity: 'Customer', payload: field('vip', 'boolean', { defaultValue: false }) });
    expect(rows(ir, 'Customer')[0]).toMatchObject({ mail: 'real@x.com', zip: 560001, vip: false });
    expect(Object.keys(rows(ir, 'Customer')[0])).toEqual(['id', 'mail', 'zip', 'vip']);
  });

  it('points new links at rows that exist', () => {
    let ir = schema([table('Customer', id()), table('Note', id(), field('text'))]);
    ir = seedTable(seedTable(ir, 'Customer', 3).ir, 'Note', 3).ir;
    ir = change(ir, { action: 'ADD_RELATION', payload: { sourceEntity: 'Customer', targetEntity: 'Note', type: 'ONE_TO_MANY' } });
    expect(findRowIssues(ir)).toEqual([]);
  });

  it('reports values that no longer fit, and repairs them only when asked', () => {
    let ir = seedTable(shop(), 'Invoice', 3).ir;
    ir.entities[0].seedData = ir.entities[0].seedData!.slice(0, 1);
    const kept = JSON.stringify(rows(ir, 'Invoice'));
    ir = carryRows(ir);
    expect(JSON.stringify(rows(ir, 'Invoice'))).toBe(kept);
    expect(findRowIssues(ir).length).toBeGreaterThan(0);
    expect(findRowIssues(repairRows(ir, 'Invoice'))).toEqual([]);
  });
});

describe('editing a cell', () => {
  it('stores the right type and refuses anything else', () => {
    const ir = seedTable(shop(), 'Product', 1).ir;
    expect(rows(editCell(ir, 'Product', 0, 'price', '129.99'), 'Product')[0].price).toBe(129.99);
    expect(() => editCell(ir, 'Product', 0, 'price', 'abc')).toThrow(/must be a number/);
    expect(() => editCell(ir, 'Product', 0, 'price', '')).toThrow(/required/);
  });
});

it('accepts a project without rows', () => expect(carryRows(normalizeIR(null).ir).entities).toEqual([]));
