import { Faker, en } from '@faker-js/faker';
import {
  RequestError,
  defaultValueOf,
  findEntity,
  findField,
  findRowIssues,
  foreignKeysOf,
  hasStoredDefault,
  insertRow,
  isAutoIncrement,
  parseText,
  parseValue,
  updateRow,
  type CanonicalIR,
  type Entity,
  type Field,
  type Row,
} from '@zero-dollar/ir-core';

const MAX_ATTEMPTS = 40;
/** Dates are generated relative to a fixed day, so the same project gives the same data. */
const REFERENCE_DATE = new Date('2026-01-01T00:00:00Z');

/** The same table with the same number of rows always produces the same next rows. */
function fakerFor(...parts: (string | number)[]): Faker {
  let hash = 2166136261;
  for (const char of parts.join('|')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const faker = new Faker({ locale: en });
  faker.seed(hash >>> 0);
  faker.setDefaultRefDate(REFERENCE_DATE);
  return faker;
}

function sampleText(faker: Faker, table: string, column: string): string {
  const c = column.toLowerCase();
  const t = table.toLowerCase();
  if (c.includes('email')) return faker.internet.email().toLowerCase();
  if (/(password|token|hash|secret|key)/.test(c)) return `sample_${faker.string.alphanumeric(20)}`;
  if (/(status|state)/.test(c)) return faker.helpers.arrayElement(['pending', 'active', 'completed', 'cancelled']);
  if (c.includes('role')) return faker.helpers.arrayElement(['admin', 'member', 'viewer']);
  if (/(method|provider)/.test(c)) return faker.helpers.arrayElement(['card', 'bank_transfer', 'cash']);
  if (c.includes('slug')) return faker.helpers.slugify(faker.commerce.productName()).toLowerCase();
  if (/(url|avatar|image)/.test(c)) return faker.image.url();
  if (c.includes('phone')) return faker.phone.number();
  if (c.includes('city')) return faker.location.city();
  if (c.includes('country')) return faker.location.country();
  if (c.includes('address')) return faker.location.streetAddress();
  if (c.includes('sku') || c.includes('code')) return faker.string.alphanumeric({ length: 8, casing: 'upper' });
  if (/(description|bio|text|body|note|comment)/.test(c)) return faker.lorem.sentence();
  if (/(name|title)/.test(c)) {
    if (/(product|item|catalog)/.test(t)) return faker.commerce.productName();
    if (/(store|company|org|vendor|supplier)/.test(t)) return faker.company.name();
    if (/(tag|category|department)/.test(t)) return faker.commerce.department();
    if (/(task|ticket|post|article|course)/.test(t)) return faker.lorem.words(3);
    return faker.person.fullName();
  }
  return faker.lorem.words(2);
}

/** A valid value for a column that is not a foreign key. */
function sampleValue(ir: CanonicalIR, entity: Entity, field: Field, faker: Faker): unknown {
  const values = ir.enums.find((e) => e.name === field.enumName)?.values;
  const c = field.name.toLowerCase();
  switch (field.type) {
    case 'string':
      return values ? faker.helpers.arrayElement(values) : sampleText(faker, entity.name, field.name);
    case 'uuid':
      return faker.string.uuid();
    case 'boolean':
      return faker.datatype.boolean({ probability: 0.75 });
    case 'integer':
      if (/(rating|stars)/.test(c)) return faker.number.int({ min: 1, max: 5 });
      if (/(^|_)age$/.test(c)) return faker.number.int({ min: 18, max: 80 });
      return faker.number.int({ min: 1, max: field.unique || field.isPrimaryKey ? 1_000_000 : 250 });
    case 'number':
      return faker.number.float({ min: 5, max: 500, fractionDigits: 2 });
    case 'datetime':
      return faker.date.recent({ days: 60 }).toISOString();
    case 'json':
      return { source: faker.internet.domainWord(), verified: faker.datatype.boolean() };
  }
}

/** Values for the foreign key columns of a new row, each key taken whole from one parent row. */
function sampleLinks(ir: CanonicalIR, entity: Entity, faker: Faker): Row {
  const values: Row = {};
  for (const key of foreignKeysOf(ir).filter((k) => k.child === entity.name)) {
    const optional = key.childColumns.some((c) => findField(entity, c)?.nullable);
    const parents = findEntity(ir, key.parent)?.seedData ?? [];
    if (parents.length === 0 || (optional && faker.number.float() < 0.15)) {
      if (optional) key.childColumns.forEach((c) => (values[c] ??= null));
      continue;
    }
    const usable = key.childColumns.length > 1
      ? // A column shared by two composite keys must agree with the parent already chosen.
        parents.filter((p) => key.childColumns.every((c, i) => values[c] == null || values[c] === p[key.parentColumns[i]]))
      : parents;
    const parent = faker.helpers.arrayElement(usable.length > 0 ? usable : parents);
    key.childColumns.forEach((c, i) => (values[c] = parent[key.parentColumns[i]]));
  }
  return values;
}

function sampleRow(ir: CanonicalIR, entity: Entity, faker: Faker): Row {
  const row = sampleLinks(ir, entity, faker);
  for (const field of entity.fields) {
    if (field.name in row || isAutoIncrement(ir, entity, field)) continue;
    if (hasStoredDefault(field) && field.type !== 'datetime') {
      row[field.name] = defaultValueOf(ir, entity, field, { now: () => '', uuid: () => faker.string.uuid() });
    } else if (field.nullable && faker.number.float() < 0.12) {
      row[field.name] = null;
    } else {
      row[field.name] = sampleValue(ir, entity, field, faker);
    }
  }
  // Later events happen after the row was created.
  const created = entity.fields.find((f) => f.type === 'datetime' && /^created(_?at)?$/i.test(f.name));
  if (created && row[created.name]) {
    const start = Date.parse(String(row[created.name]));
    for (const field of entity.fields) {
      if (field.type === 'datetime' && row[field.name] && /(updated|expires|deleted|completed)(_?at)?$/i.test(field.name)) {
        row[field.name] = new Date(start + faker.number.int({ min: 3_600_000, max: 7 * 86_400_000 })).toISOString();
      }
    }
  }
  return row;
}

export interface SeedResult {
  ir: CanonicalIR;
  added: number;
  /** Other tables that were filled first, because rows here need them. */
  parents: string[];
}

/** Adds up to `count` valid rows. Empty tables that they depend on are filled first. */
export function seedTable(source: CanonicalIR, name: string, count: number, path: string[] = []): SeedResult {
  let ir = source;
  const parents: string[] = [];
  for (const key of foreignKeysOf(ir).filter((k) => k.child === name && k.parent !== name && !path.includes(k.parent))) {
    const existing = findEntity(ir, key.parent)?.seedData?.length ?? 0;
    // One-to-one needs a free parent for every row; otherwise a few are enough.
    const own = findEntity(ir, name)?.seedData?.length ?? 0;
    const needed = key.type === 'ONE_TO_ONE' ? own + count : Math.min(1, count);
    if (existing >= needed) continue;
    const result = seedTable(ir, key.parent, Math.max(needed - existing, existing === 0 ? 5 : 0), [...path, name]);
    ir = result.ir;
    if (result.added > 0) parents.push(...result.parents, key.parent);
  }

  let added = 0;
  for (let i = 0; i < count; i++) {
    const position = findEntity(ir, name)?.seedData?.length ?? 0;
    const faker = fakerFor(name, position);
    let inserted = false;
    for (let attempt = 0; attempt < MAX_ATTEMPTS && !inserted; attempt++) {
      try {
        ir = insertRow(ir, name, sampleRow(ir, findEntity(ir, name)!, faker)).ir;
        inserted = true;
      } catch (error) {
        // A clash with an existing row: try the next random row. Anything else is a bug.
        if (!(error instanceof RequestError)) throw error;
      }
    }
    if (!inserted) break;
    added++;
  }
  return { ir, added, parents: [...new Set(parents)] };
}

/**
 * Carries sample rows through a schema change. Removed columns are dropped, values are
 * converted when the column type allows it, and new columns are filled. Values that no
 * longer fit are kept, so `findRowIssues` can report them; nothing is silently replaced.
 */
export function carryRows(ir: CanonicalIR): CanonicalIR {
  let result: CanonicalIR = {
    ...ir,
    entities: ir.entities.map((entity) => {
      if (!entity.seedData?.length) return entity;
      return {
        ...entity,
        seedData: entity.seedData.map((row) => {
          const next: Row = {};
          for (const field of entity.fields) {
            if (row[field.name] !== undefined) next[field.name] = convertValue(field, row[field.name]);
          }
          return next;
        }),
      };
    }),
  };

  // New columns are filled after conversion, so links can point at converted keys.
  for (const { name } of ir.entities) {
    const rows = findEntity(result, name)?.seedData ?? [];
    rows.forEach((row, index) => {
      const entity = findEntity(result, name)!;
      const missing = entity.fields.filter((f) => row[f.name] === undefined);
      if (missing.length === 0) return;
      const faker = fakerFor(name, index, ...missing.map((f) => f.name));
      const links = sampleLinks(result, entity, faker);
      const filled: Row = { ...row };
      for (const field of missing) {
        filled[field.name] =
          field.name in links
            ? links[field.name]
            : hasStoredDefault(field) || isAutoIncrement(result, entity, field)
              ? defaultValueOf(result, { ...entity, seedData: findEntity(result, name)!.seedData }, field)
              : field.nullable || foreignKeysOf(result).some((k) => k.child === name && k.childColumns.includes(field.name))
                ? null
                : sampleValue(result, entity, field, faker);
      }
      result = replaceRow(result, name, index, filled);
    });
  }
  return result;
}

function replaceRow(ir: CanonicalIR, table: string, index: number, row: Row): CanonicalIR {
  return {
    ...ir,
    entities: ir.entities.map((e) =>
      e.name === table ? { ...e, seedData: e.seedData!.map((old, i) => (i === index ? row : old)) } : e
    ),
  };
}

function convertValue(field: Field, value: unknown): unknown {
  if (value === null || parseValue({ type: field.type }, value).ok) return value;
  if (field.type === 'string') return typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (field.type === 'json') return value;
  const parsed = parseText({ type: field.type }, String(value));
  return parsed.ok ? parsed.value : value;
}

/** Replaces only the invalid parts of invalid rows. Runs when the user asks for it. */
export function repairRows(source: CanonicalIR, table: string): CanonicalIR {
  let ir = source;
  for (const key of foreignKeysOf(ir).filter((k) => k.child === table)) {
    if (!findEntity(ir, key.parent)?.seedData?.length) ir = seedTable(ir, key.parent, 5).ir;
  }
  for (let round = 0; round < MAX_ATTEMPTS; round++) {
    const issues = findRowIssues(ir).filter((issue) => issue.table === table);
    if (issues.length === 0) break;
    for (const { row: index, columns } of issues) {
      const entity = findEntity(ir, table)!;
      const sample = sampleRow(ir, entity, fakerFor('repair', table, index, round));
      const row = { ...entity.seedData![index] };
      columns.forEach((c) => {
        row[c] = c in sample ? sample[c] : defaultValueOf(ir, entity, findField(entity, c)!);
      });
      ir = replaceRow(ir, table, index, row);
    }
  }
  return ir;
}

/** Turns what was typed into a table cell into a stored value, then applies it as an update. */
export function editCell(ir: CanonicalIR, table: string, index: number, column: string, text: string): CanonicalIR {
  const field = findField(findEntity(ir, table), column);
  if (!field) throw new RequestError(404, 'NOT_FOUND', `Column "${column}" does not exist.`);
  let value: unknown = text;
  if (text === '' && (field.nullable || field.type !== 'string')) value = null;
  else if (field.type === 'json') {
    try {
      value = JSON.parse(text);
    } catch {
      throw new RequestError(400, 'INVALID_FIELDS', `${column} must be valid JSON.`);
    }
  } else {
    const values = ir.enums.find((e) => e.name === field.enumName)?.values;
    const parsed = parseText({ type: field.type, values }, text);
    if (!parsed.ok) throw new RequestError(400, 'INVALID_FIELDS', `${column} ${parsed.message}.`);
    value = parsed.value;
  }
  return updateRow(ir, table, index, { [column]: value }).ir;
}
