import type { CanonicalIR } from '@zero-dollar/ir-core';

/** The part of a design that ends up in the code. Sample rows never leave Archeon. */
export function exportedDesign(ir: CanonicalIR): CanonicalIR {
  return { ...ir, notes: [], entities: ir.entities.map(({ seedData: _, ...entity }) => entity) };
}
