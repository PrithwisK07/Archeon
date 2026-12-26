/** Letters first, then letters, digits and underscores. Valid in Prisma, Postgres and TypeScript. */
export const NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;
export const MAX_NAME_LENGTH = 63;

/**
 * Names Prisma refuses for models and enums, found by running its parser over candidates
 * (`names.test.ts` keeps this honest). SQL keywords such as `User`, `Order` or `Group` are
 * absent on purpose: generated SQL always quotes identifiers, so they work.
 */
export const RESERVED_TYPE_NAMES: ReadonlySet<string> = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if implements import in instanceof interface let new null package ' +
    'private protected public return super switch this throw true try typeof var void while with ' +
    'yield String Int BigInt Float Decimal DateTime Json Bytes Boolean PrismaClient ' +
    // Refused by the Prisma client generator rather than the parser.
    'async await using Prisma'
  ).split(' ')
);

/** `OrderItem` -> `orderItem`. This is exactly how Prisma names the client property. */
export function accessorName(entity: string): string {
  return entity.charAt(0).toLowerCase() + entity.slice(1);
}

/** URL segment and file name for a table. Table names are unique ignoring case, so this is too. */
export function slugName(entity: string): string {
  return entity.toLowerCase();
}

/** `OrderItem` -> `order_item`. */
export function snakeName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

export function singular(word: string): string {
  if (/ies$/i.test(word) && word.length > 4) return word.replace(/ies$/i, 'y');
  if (/(ses|xes|zes|ches|shes)$/i.test(word)) return word.replace(/es$/i, '');
  if (/s$/i.test(word) && !/(ss|us|is)$/i.test(word)) return word.slice(0, -1);
  return word;
}

/** Comparable form of a table name: `OrderItems` and `order_item` both give `orderitem`. */
export function nameStem(name: string): string {
  return singular(name).replace(/_/g, '').toLowerCase();
}

/** Returns `base`, or `base2`, `base3`... if it is taken. Comparison ignores case. */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((name) => name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  let n = 2;
  while (used.has(`${base}${n}`.toLowerCase())) n++;
  return `${base}${n}`;
}
