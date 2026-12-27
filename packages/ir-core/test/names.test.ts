import * as prisma from '@prisma/prisma-schema-wasm';
import { describe, expect, it } from 'vitest';
import { RESERVED_TYPE_NAMES, accessorName, nameStem, snakeName, uniqueName } from '../src';

const accepts = (name: string) => {
  try {
    prisma.validate(
      JSON.stringify({
        prismaSchema: `datasource db {\n provider = "postgresql"\n url = env("X")\n}\nmodel ${name} {\n id String @id\n}\n`,
      })
    );
    return true;
  } catch {
    return false;
  }
};

describe('reserved names', () => {
  const clientOnly = ['async', 'await', 'using', 'Prisma'];
  it('blocks exactly what Prisma blocks', () => {
    const blockedByPrisma = [...RESERVED_TYPE_NAMES].filter((n) => !clientOnly.includes(n));
    expect(blockedByPrisma.filter(accepts)).toEqual([]);
  });
  it.each(['User', 'Order', 'Group', 'Table', 'Class', 'Key', 'Index', 'select'])('allows %s', (name) => {
    expect(accepts(name)).toBe(true);
    expect(RESERVED_TYPE_NAMES.has(name)).toBe(false);
  });
});

describe('derived names', () => {
  it('matches Prisma client property names', () => {
    expect(accessorName('OrderItem')).toBe('orderItem');
    expect(accessorName('table_1')).toBe('table_1');
  });
  it('converts and compares names', () => {
    expect(snakeName('OrderItemID')).toBe('order_item_id');
    expect(nameStem('OrderItems')).toBe(nameStem('order_item'));
    expect(['Categories', 'Boxes', 'Address', 'Status', 'Users'].map(nameStem)).toEqual([
      'category', 'box', 'address', 'status', 'user',
    ]);
    expect(uniqueName('User', ['user', 'User2'])).toBe('User3');
  });
});
